"""Car-side LoRaWAN application agent; connect its hex-line I/O to an AT/modem bridge.

Receives authenticated small application frames, persists partial transfers,
applies configuration revisions atomically and emits authenticated ACK/missing
requests as outgoing frame lines. Never sends ECU commands.
"""
from __future__ import annotations
import argparse
import json
import os
import sys
import time
from pathlib import Path

from control.config_core import apply_changes, read_config, revision_lock, write_config
from control.lorawan_protocol import Assembler, split_message

ROOT = Path(os.getenv("CAR_RADIO_STATE",str(Path.home()/".local/state/car-dashboard/radio")))
CONFIG = Path(os.getenv("CAR_UI_CONFIG",str(Path.home()/".config/car-dashboard/ui-config.json")))
SECRET_HEX = os.getenv("CAR_LINK_KEY","")

def load_agent_state(path):
    try:
        result=json.loads(path.read_text(encoding="utf-8"))
        if isinstance(result,dict):
            return result
    except (OSError,ValueError):
        pass
    return {"last_sequence":0,"parts":[]}

def save_state(path, assembler):
    path.parent.mkdir(parents=True,exist_ok=True)
    state={"last_sequence":assembler.last_sequence,"parts":[
        {"sequence":seq,"kind":kind,"count":count,"digest":digest.hex(),
         "chunks":{str(i):v.hex() for i,v in chunks.items()}}
        for (seq,kind,count,digest),chunks in assembler.pending.items()]}
    tmp=path.with_suffix(".tmp")
    with tmp.open("w",encoding="utf-8") as file:
        json.dump(state,file,separators=(",",":"));file.flush();os.fsync(file.fileno())
    os.chmod(tmp,0o600)
    os.replace(tmp,path)
    fd=os.open(path.parent,os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)

def new_assembler(secret, state):
    agent=Assembler(secret,int(state.get("last_sequence",0)))
    for row in state.get("parts",[]):
        try:
            ident=(int(row["sequence"]),int(row["kind"]),int(row["count"]),bytes.fromhex(row["digest"]))
            if ident[0]<=agent.last_sequence:continue
            parts={int(i):bytes.fromhex(v) for i,v in row["chunks"].items()}
            if len(parts)>1024:continue
            agent.pending[ident]=parts
        except (KeyError,TypeError,ValueError):
            continue
    return agent

def apply_message(message, path=CONFIG):
    kind=message["kind"]
    payload=message["payload"]
    if kind=="configuration":
        if not isinstance(payload,dict) or set(payload)!={"revision","changes"}:
            raise ValueError("Malformed config delta")
        with revision_lock(path):
            current=read_config(path)
            rev=payload["revision"]
            if type(rev) is int and rev==current["revision"]:
                repeated=apply_changes(current,rev+1,payload["changes"]);repeated["revision"]=rev
                if repeated==current:return {"revision":message["sequence"],"configRevision":rev,"applied":True,"kind":"configuration"}
            if type(rev) is not int or rev!=current["revision"]+1:
                raise ValueError("Configuration dependency missing; request an earlier revision")
            changed=apply_changes(current,rev,payload["changes"])
            write_config(path,changed)
        return {"revision":message["sequence"],"configRevision":rev,"applied":True,"kind":"configuration"}
    if kind in ("ui-patch","recorder-patch"):
        from control.patches import install_patch
        repo=Path(os.getenv("CAR_CODE_REPO",str(Path(__file__).resolve().parents[1])))
        overrides=Path(os.getenv("CAR_OVERRIDE_DIR","/var/lib/car-dashboard/overrides"))
        public=Path(os.getenv("CAR_SIGNING_PUBLIC_PEM","/etc/car-dashboard/update-signing.pub"))
        if not public.is_file():
            raise ValueError("No trusted offline update signing key installed; code patch rejected")
        installed=install_patch(payload,repo,overrides,public)
        if installed["component"]=="recorder":
            # Do not interrupt OBD logging mid-drive. Activation service applies
            # the installed overlay only when safely stationary or offline.
            pending=overrides/"recorder-update-pending"
            pending.parent.mkdir(parents=True,exist_ok=True)
            pending.write_text(installed["sha256"],encoding="ascii")
        return {"revision":message["sequence"],"applied":True,"kind":kind,"target":installed["sha256"]}
    return {"kind":kind,"status":"received"}

def process_frame(agent, frame, state_path, config_path, secret):
    result=agent.accept(frame)
    save_state(state_path,agent)
    if result is None:
        return []
    try:
        response=apply_message(result,config_path)
    except (ValueError,TypeError,OSError) as exc:
        response={"revision":result["sequence"],"applied":False,"error":str(exc)[:140]}
    # Agent state persists the last authenticated sequence, even after a failed
    # apply; home can send a new sequence with full configuration when needed.
    outgoing=split_message("ack",max(1,result["sequence"]),response,secret)
    return outgoing

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--receive-hex",help="Single LoRaWAN application frame as hex, for integration testing")
    parser.add_argument("--report-missing",type=int,help="Request any not-yet-received frame indices")
    args=parser.parse_args()
    try:
        secret=bytes.fromhex(SECRET_HEX)
    except ValueError:
        secret=b""
    if len(secret)<32:
        raise SystemExit("Set CAR_LINK_KEY to at least 32 bytes of random hex in the agent environment")
    state_file=ROOT/"state.json"
    agent=new_assembler(secret,load_agent_state(state_file))
    if args.report_missing is not None:
        requested=agent.missing(args.report_missing)
        for frame in split_message("chunk-request",max(1,int(time.time())%(2**32)),requested or
                                   {"sequence":args.report_missing,"missing":[]},secret):
            print(frame.hex())
        return
    def handle(line):
        line=line.strip()
        if not line:return
        try:
            frames=process_frame(agent,bytes.fromhex(line),state_file,CONFIG,secret)
            for frame in frames:
                print(frame.hex(),flush=True)
        except (ValueError,TypeError,OSError) as exc:
            print(f"Rejected radio frame: {exc}",file=sys.stderr,flush=True)
    if args.receive_hex:
        handle(args.receive_hex)
    else:
        for line in sys.stdin:
            handle(line)

if __name__=="__main__":
    main()
