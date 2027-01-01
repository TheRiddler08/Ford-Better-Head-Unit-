import assert from 'node:assert/strict';
import test from 'node:test';
// Registration needs DOM constructors; value handling itself needs no DOM.
globalThis.HTMLElement=class {};
globalThis.customElements={define(){}};
globalThis.window={};
const {number,display,temperature,targetView,currentPage,editorSchema,WIDGET_DEFAULTS,gpsLabel}=await import('../home_assistant/drive_console.js');
test('a connected receiver waiting for a fix is distinct from disconnection',()=>{
  const hass={connected:true,states:{'binary_sensor.car_gps_fix':{state:'off',attributes:{receiver_connected:true}}}};
  assert.equal(gpsLabel(hass),'waiting for fix');
  assert.equal(gpsLabel({...hass,connected:false}),'unavailable');
  hass.states['device_tracker.car_location']={state:'not_home',attributes:{latitude:40,longitude:-100}};
  assert.equal(gpsLabel(hass),'connected');
  hass.states['device_tracker.car_location'].state='unavailable';hass.states['binary_sensor.car_gps_fix'].state='unavailable';
  assert.equal(gpsLabel(hass),'unavailable');
  hass.states['binary_sensor.car_gps_fix']={state:'off',attributes:{receiver_connected:false}};
  assert.equal(gpsLabel(hass),'disconnected');
});
test('missing, stale and disconnected values never become a fabricated zero',()=>{
  for(const value of ['unavailable','unknown','',undefined,null,'NaN','Infinity']){
    assert.equal(number({connected:true,states:{speed:{state:value}}},'speed'),null);
  }
  assert.equal(number({connected:false,states:{speed:{state:'55'}}},'speed'),null);
  assert.equal(display(null),'—');
});
test('real zero and fractional readings survive',()=>{
  assert.equal(number({connected:true,states:{speed:{state:'0'}}},'speed'),0);
  assert.equal(number({connected:true,states:{speed:{state:'55.5'}}},'speed'),55.5);
});

test('HA temperature conversion is respected without converting Fahrenheit twice',()=>{
  assert.equal(temperature(100,'°C','F'),212);
  assert.equal(temperature(212,'°F','F'),212);
  assert.equal(temperature(212,'°F','C'),100);
  assert.equal(temperature(273.15,'K','C'),0);
  assert.equal(temperature(null,'°C','F'),null);
});

test('native tabs are selected by their actual saved path without restoring removed pages',()=>{
  const views=[{title:'My home',path:'my-home'},{title:'My map',path:'gps'}];
  assert.equal(targetView(views,'gps'),views[1]);
  assert.equal(targetView(views,'home'),views[0]);
  assert.equal(targetView(views,'health'),undefined);
});
test('page appearance and navigation controls live in the page card',()=>{
  const one={widget:'page',type:'custom:drive-console-widget',background_color:'red'};
  assert.equal(currentPage({cards:[one]}),one);
  assert.deepEqual(currentPage({cards:[]}),{});
  const names=schema=>schema.flatMap(field=>[field.name,...(field.schema?names(field.schema):[])]);
  for(const key of ['show_tabs','show_header','show_rail','show_dock','navigation_items','dock_items','page_layout','custom_css'])assert.ok(names(editorSchema('page')).includes(key));
  assert.equal(WIDGET_DEFAULTS.page.show_tabs,false);
  assert.equal(WIDGET_DEFAULTS.page.show_dock,false);
  for(const kind of ['clock','media','map','vehicleArt','gauges','metrics','value','text','link'])assert.ok(names(editorSchema(kind)).includes('custom_css'));
});

test('raw code editor exposes all sources and keeps network blocked in custom frame',async()=>{
  const {htmlDocument}=await import('../home_assistant/drive_console.js');
  const fields=editorSchema('html').flatMap(f=>f.schema||[f]).map(f=>f.name);
  for(const field of ['html','css','javascript'])assert.ok(fields.includes(field));
  const doc=htmlDocument({html:'<h1>Custom car</h1>',javascript:'window.x="</script>";'});
  assert.ok(doc.includes("connect-src 'none'"));
  assert.ok(doc.includes('window.driveData'));
  assert.ok(doc.includes('window.x="<\\/script>"'));
});

test('map and GPS status share the tracker position, regardless of missing or differently named binary sensor',async()=>{
  const {gpsPosition}=await import('../home_assistant/drive_console.js');
  const states={'device_tracker.car_location':{state:'not_home',attributes:{latitude:38.36,longitude:-81.62}},'binary_sensor.car_gps_fix':{state:'off'}};
  const h={connected:true,states};
  assert.equal(gpsPosition(h).latitude,38.36);
  assert.equal(gpsPosition({...h,connected:false}),null);
  states['device_tracker.car_location'].state='unavailable';
  assert.equal(gpsPosition(h),null);
  assert.equal(gpsPosition({connected:true,states:{}}),null);
});

test('navigation defaults do not share mutable state',async()=>{
  const {defaultNavigation}=await import('../home_assistant/drive_console.js');
  const one=defaultNavigation(),two=defaultNavigation();one.markers.push({lat:1,lon:2});assert.equal(two.markers.length,0);
});

test('home card preferences keep native slots and never mutate saved pages',async()=>{
  const {pageCards}=await import('../home_assistant/drive_console.js');
  const cards=['clock','custom','map','media'];
  const configs=cards.map(widget=>({type:'custom:drive-console-widget',widget}));
  configs[1]={type:'entities'};
  const prefs={home:{map:{visible:false,order:30},clock:{visible:true,order:20},media:{visible:true,order:10}}};
  const names=settings=>pageCards(cards,configs,settings).map(([,card])=>card);
  assert.deepEqual(names(prefs),['media','custom','clock']);
  assert.deepEqual(names(null),['clock','custom','map','media']);
});

test('stale, blank and disconnected readings cannot trigger an automatic reload',async()=>{
  const {canReloadDashboard}=await import('../home_assistant/drive_console.js');
  const id='sensor.car_speed',now=Date.now()/1000;
  const hass=(state,recorded_at)=>({connected:true,states:{[id]:{state,attributes:{recorded_at}}}});
  for(const input of [hass('0',now-60),hass('0',now+60),hass('   ',now),hass(false,now),{...hass('0',now),connected:false}]){
    assert.equal(number(input,id),null);
    assert.equal(canReloadDashboard(input),false);
  }
  assert.equal(canReloadDashboard(hass('0.5',now)),false);
  assert.equal(canReloadDashboard(hass('0',now)),true);
});

test('renamed car tracker and receiver are resolved without substituting another device',async()=>{
  const {gpsPosition}=await import('../home_assistant/drive_console.js');
  const tracker={state:'not_home',attributes:{latitude:1,longitude:2}};
  const h={connected:true,entities:{
    'device_tracker.phone':{platform:'mobile_app'},
    'device_tracker.car_location_2':{platform:'car_console'},
    'binary_sensor.receiver_2':{platform:'car_console'}
  },states:{
    'device_tracker.phone':tracker,
    'device_tracker.car_location_2':tracker,
    'binary_sensor.receiver_2':{state:'on',attributes:{receiver_connected:true}}
  }};
  assert.equal(gpsPosition(h),tracker.attributes);
  assert.equal(gpsPosition(h,'device_tracker.explicit'),null);
  h.entities['device_tracker.extra']={platform:'car_console'};
  assert.equal(gpsPosition(h),null);
  assert.equal(gpsLabel(h),'fix reported · position unavailable');
  h.states['binary_sensor.receiver_2'].state='off';
  assert.equal(gpsLabel(h),'waiting for fix');
  delete h.entities['device_tracker.car_location_2'];
  assert.equal(gpsPosition(h),null);
});
