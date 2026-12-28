// ActionSync Gear: the pick-lists. Sport type -> sport -> piece of gear, and for each piece how it's sized,
// which photos to take, and any safety note buyers should read. Skiing follows the house rule: alpine,
// cross-country, touring and backcountry are separate sports; canoe, kayak and SUP are never lumped together.
(function(){
var G = window.GEAR = {};

// ---- How things are sized. 'fit' = which "My sizes" field it's checked against (blank = never hidden).
G.SIZE_KINDS = {
  foot:    { label:'Size', fit:'foot' },
  ski:     { label:'Length (cm)', unit:'cm', fit:'height', wt:true, range:function(h){ return [h - 20, h + 5]; } },
  board:   { label:'Length (cm)', unit:'cm', fit:'height', wt:true, range:function(h){ return [h - 32, h - 8]; } },
  xcski:   { label:'Length (cm)', unit:'cm', fit:'height', wt:true, range:function(h){ return [h, h + 30]; } },
  pole:    { label:'Length (cm)', unit:'cm', fit:'height', range:function(h){ return [Math.round(h * 0.64), Math.round(h * 0.74)]; } },
  xcpole:  { label:'Length (cm)', unit:'cm', fit:'height', range:function(h){ return [Math.round(h * 0.80), Math.round(h * 0.93)]; } },
  skin:    { label:'Fits skis up to (cm)', unit:'cm' },
  // Tops and bottoms are separate (plenty of people are an L jacket and XL pants). Measurements are optional and,
  // when both the buyer and the seller have one, they beat the letter size.
  top:     { label:'Size', letters:['XXS','XS','S','M','L','XL','XXL','XXXL'], fit:'top', gender:true, meas:['chest'] },
  bottom:  { label:'Size', letters:['XXS','XS','S','M','L','XL','XXL','XXXL'], fit:'bottom', gender:true, meas:['waist', 'inseam'] },
  apparel: { label:'Size', letters:['XXS','XS','S','M','L','XL','XXL','XXXL'], fit:'clothing', gender:true, meas:['chest', 'waist'] },
  glove:   { label:'Size', letters:['XS','S','M','L','XL','XXL'], fit:'glove', gender:true },
  helmet:  { label:'Size', letters:['XS','S','M','L','XL','One size'], fit:'helmet', meas:['head'] },
  frame:   { label:'Frame size', letters:['XXS','XS','S','M','L','XL','XXL'], fit:'frame' },
  letter:  { label:'Size', letters:['XS','S','M','L','XL','XXL'] },
  boat:    { label:'Length (ft)', unit:'ft', wt:true, wtLabel:'Paddler weight / max load' },
  rope:    { label:'Length (m)', unit:'m' },
  volume:  { label:'Volume (L)', unit:'L' },
  people:  { label:'Sleeps', unit:'people' },
  temp:    { label:'Rated to (°C)', unit:'°C' },
  none:    { label:'' }
};

// Body measurements, stored in cm. tol = how far apart (cm) still counts as a fit. head is a range on the helmet ("55–59 cm").
G.MEAS = {
  chest:  { name:'Chest', hint:'around the fullest part', tol:5 },
  waist:  { name:'Waist', hint:'where your pants sit', tol:4 },
  inseam: { name:'Inseam', hint:'crotch to ankle', tol:3 },
  head:   { name:'Head', hint:'around your forehead', range:true, unit:'cm' }
};
G.toCm = function(u, v){ v = Number(v); return v > 0 ? Math.round((u === 'in' ? v * 2.54 : v) * 2) / 2 : null; };
G.fromCm = function(u, v){ return v == null || v === '' ? '' : u === 'in' ? Math.round(v / 2.54 * 2) / 2 : v; };
G.toKg = function(u, v){ v = Number(v); return v > 0 ? Math.round((u === 'lb' ? v * 0.45359 : v) * 2) / 2 : null; };
G.fromKg = function(u, v){ return v == null || v === '' ? '' : u === 'lb' ? Math.round(v / 0.45359) : v; };
G.cmLabel = function(v){ return v + ' cm / ' + Math.round(v / 2.54 * 2) / 2 + ' in'; };
G.kgLabel = function(v){ return Math.round(v / 0.45359) + ' lb / ' + v + ' kg'; };

// ---- Photo checklists: what buyers always ask to see.
G.SHOTS = {
  ski:    ['Whole thing, top', 'Base (underneath)', 'Edges close up', 'Tips and tails', 'Bindings, if mounted'],
  boot:   ['Both, from the side', 'Soles (toe and heel)', 'Liners', 'Size on the shell or label', 'Buckles / laces'],
  shoe:   ['Both, from the side', 'Soles', 'Inside / insoles', 'Size label'],
  bike:   ['Drive side', 'Other side', 'Serial number (under the bottom bracket)', 'Drivetrain close up', 'Fork / shock stanchions', 'Any scratches or damage'],
  boat:   ['Whole boat, side on', 'Hull underneath', 'Inside / seats / cockpit', 'Any repairs or deep scratches'],
  board:  ['Top', 'Bottom', 'Rails / fins', 'Any dings or repairs'],
  helmet: ['Outside', 'Inside foam', 'Date sticker inside', 'Straps and buckle'],
  soft:   ['The whole thing', 'Most-worn part close up', 'Label with the make date'],
  hard:   ['The whole thing', 'Gates / triggers / moving parts', 'Any wear or grooves', 'Make date or serial if marked'],
  beacon: ['Front', 'Battery compartment', 'Firmware version (on screen at start-up)', 'Back label'],
  tent:   ['Set up', 'Poles', 'Floor', 'Any tears or repairs'],
  pack:   ['Front', 'Back panel and straps', 'Inside', 'Any wear'],
  wear:   ['Front', 'Back', 'Size label', 'Any wear or repairs'],
  any:    ['The whole thing', 'Brand / model label', 'Any wear or damage'],
  made:   ['The whole thing', 'Close up of the work', 'Next to something for size', 'Colours or options, if there are a few']
};

// ---- Safety notes buyers see (and sellers are asked to cover in the description).
G.SAFETY = {
  helmet: { t:'Buying a used helmet', b:'Helmets are made to take one hard hit, and the damage isn’t always visible. Only buy used if: the seller says it’s never been crashed or dropped hard, it’s under about 5 years old (date sticker inside), the shell and foam have no cracks or dents, and the straps and buckle work. If in doubt, buy new.' },
  soft:   { t:'Ropes, harnesses and slings', b:'Soft gear wears out with age and use, and some chemicals (battery acid, solvents) weaken it with no visible sign. Check the make date (most makers say retire after about 10 years even unused), ask how it was used and stored, and look for fuzzing, flat or stiff spots, discolouring and a worn belay loop. If you can’t trust its history, don’t trust your life to it.' },
  hard:   { t:'Climbing hardware', b:'Look for cracks, sharp edges and deep rope grooves, and check gates and triggers spring back fully. Ask whether it’s been dropped from height or held big falls. Cams: check the slings’ age like soft gear.' },
  beacon: { t:'Avalanche transceivers', b:'Check the age (many makers recommend retiring after 5–10 years), that the firmware is current (makers list the latest version), and that the battery contacts are clean. Do a range and search check with another beacon before you trust it. Old single-antenna (analog) beacons are out of date.' },
  airbag: { t:'Avalanche airbag packs', b:'Ask when it was last test-deployed and whether the cylinder (or battery for fan packs) is included and filled. Test-deploy it before the season — the maker explains how.' },
  pfd:    { t:'Life jackets / PFDs', b:'It must be approved where you paddle (in Canada, look for the Transport Canada label). Check the foam isn’t crushed or hard, the fabric isn’t faded or torn, and buckles and zips work. Inflatables: check the cylinder and service date.' },
  binding:{ t:'Ski bindings', b:'Shops only adjust or remount bindings on the maker’s current approved list. Ask the model and year, and check with a shop before buying if you’ll need them set up for your boots.' },
  ice:    { t:'Crampons, ice tools and screws', b:'Look for cracks, bent or very short points, and damaged straps or bails. Ice screws: the teeth must be sharp and undamaged, and the threads straight.' }
};

// ---- Gear: id -> [name, size kind, shots, safety]
G.ITEMS = {
  skis:['Skis','ski','ski'], ski_bindings:['Bindings','none','any','binding'], ski_boots:['Boots','foot','boot'], ski_poles:['Poles','pole','any'],
  touring_skis:['Touring skis','ski','ski'], tech_bindings:['Touring bindings','none','any','binding'], touring_boots:['Touring boots','foot','boot'], skins:['Skins','skin','any'],
  xc_skis:['Skis','xcski','ski'], xc_boots:['Boots','foot','shoe'], xc_bindings:['Bindings','none','any'], xc_poles:['Poles','xcpole','any'],
  snowboard:['Snowboard','board','ski'], sb_bindings:['Bindings','letter','any'], sb_boots:['Boots','foot','boot'],
  splitboard:['Splitboard','board','ski'], split_bindings:['Splitboard bindings','letter','any'],
  snowshoes:['Snowshoes','none','any'],
  beacon:['Avalanche transceiver','none','beacon','beacon'], probe:['Probe','none','any'], shovel:['Shovel','none','any'], airbag:['Airbag pack','volume','pack','airbag'],
  snow_helmet:['Helmet','helmet','helmet','helmet'], goggles:['Goggles','none','any'], snow_jacket:['Jacket','top','wear'], snow_pants:['Pants','bottom','wear'], snow_gloves:['Gloves / mitts','glove','wear'], snow_pack:['Pack','volume','pack'],
  mtb:['Mountain bike','frame','bike'], road_bike:['Road bike','frame','bike'], gravel_bike:['Gravel bike','frame','bike'], ebike:['E-bike','frame','bike'], bmx:['BMX / dirt jump bike','none','bike'], kids_bike:['Kids’ bike','none','bike'],
  wheels:['Wheels','none','any'], fork:['Fork','none','any'], shock:['Rear shock','none','any'], drivetrain:['Drivetrain parts','none','any'], brakes:['Brakes','none','any'], pedals:['Pedals','none','any'],
  bike_helmet:['Helmet','helmet','helmet','helmet'], fullface:['Full-face helmet','helmet','helmet','helmet'], bike_shoes:['Shoes','foot','shoe'], pads:['Pads / armour','apparel','wear'], bike_wear:['Clothing','apparel','wear'], bike_pack:['Pack / hydration','volume','pack'], bike_rack:['Car rack','none','any'],
  canoe:['Canoe','boat','boat'], canoe_paddle:['Paddle','none','any'],
  ww_kayak:['Whitewater kayak','boat','boat'], sea_kayak:['Sea / touring kayak','boat','boat'], rec_kayak:['Recreational kayak','boat','boat'], kayak_paddle:['Paddle','none','any'], spray_skirt:['Spray skirt','letter','any'],
  sup:['SUP board','boat','board'], sup_paddle:['Paddle','none','any'],
  surfboard:['Surfboard','boat','board'], wetsuit:['Wetsuit','apparel','wear'], leash:['Leash','none','any'],
  pfd:['PFD / life jacket','top','wear','pfd'], drysuit:['Drysuit / drytop','apparel','wear'], water_helmet:['Helmet','helmet','helmet','helmet'], dry_bag:['Dry bags','volume','any'],
  climb_shoes:['Climbing shoes','foot','shoe'], harness:['Harness','bottom','soft','soft'], rope:['Rope','rope','soft','soft'], quickdraws:['Quickdraws','none','hard','hard'], cams:['Cams / nuts','none','hard','hard'],
  belay:['Belay device / carabiners','none','hard','hard'], climb_helmet:['Helmet','helmet','helmet','helmet'], crash_pad:['Crash pad','none','any'], chalk:['Chalk bag','none','any'],
  ice_tools:['Ice tools / axe','none','hard','ice'], crampons:['Crampons','none','hard','ice'], ice_screws:['Ice screws','none','hard','ice'], mtn_boots:['Mountaineering boots','foot','boot'],
  hike_boots:['Hiking boots','foot','shoe'], trail_shoes:['Trail shoes','foot','shoe'], backpack:['Backpack','volume','pack'], daypack:['Daypack','volume','pack'], trek_poles:['Trekking poles','none','any'],
  tent:['Tent','people','tent'], sleeping_bag:['Sleeping bag','temp','any'], sleeping_pad:['Sleeping pad','none','any'], stove:['Stove / cook kit','none','any'], water_filter:['Water filter','none','any'], bear_can:['Bear canister','none','any'],
  cooler:['Cooler','volume','any'], camp_chair:['Chairs / table','none','any'], lantern:['Lights / lantern','none','any'],
  outer_jacket:['Jacket','top','wear'], outer_pants:['Pants','bottom','wear'], run_vest:['Running vest','volume','pack'],
  skateboard:['Skateboard','none','board'], skate_shoes:['Shoes','foot','shoe'], inline_skates:['Inline / roller skates','foot','boot'], ice_skates:['Ice skates','foot','boot'], skate_helmet:['Helmet','helmet','helmet','helmet'], skate_pads:['Pads','apparel','wear'],
  rod:['Rod','none','any'], reel:['Reel','none','any'], fly_rod:['Fly rod','none','any'], waders:['Waders','foot','wear'], tackle:['Tackle / flies','none','any'],
  moto_helmet:['Helmet','helmet','helmet','helmet'], moto_jacket:['Jacket','top','wear'], moto_pants:['Pants','bottom','wear'], moto_boots:['Boots','foot','boot'], moto_gloves:['Gloves','glove','wear'], moto_goggles:['Goggles','none','any'], moto_armour:['Armour / pressure suit','top','wear'],
  other:['Something else','none','any']
};

// ---- Sport type -> sport -> gear
G.GROUPS = [
  { id:'snow', name:'Snow', icon:'❄️', sports:[
    { id:'alpine', name:'Alpine skiing', items:['skis','ski_bindings','ski_boots','ski_poles','snow_helmet','goggles','snow_jacket','snow_pants','snow_gloves','other'] },
    { id:'touring', name:'Ski touring', items:['touring_skis','tech_bindings','touring_boots','skins','ski_poles','snow_pack','snow_helmet','snow_jacket','snow_gloves','other'] },
    { id:'backcountry', name:'Backcountry skiing', items:['touring_skis','tech_bindings','touring_boots','skins','beacon','probe','shovel','airbag','snow_pack','snow_helmet','other'] },
    { id:'xc', name:'Cross-country skiing', items:['xc_skis','xc_boots','xc_bindings','xc_poles','snow_jacket','snow_gloves','other'] },
    { id:'snowboard', name:'Snowboarding', items:['snowboard','sb_bindings','sb_boots','snow_helmet','goggles','snow_jacket','snow_pants','snow_gloves','other'] },
    { id:'splitboard', name:'Splitboarding', items:['splitboard','split_bindings','sb_boots','skins','beacon','probe','shovel','airbag','snow_pack','other'] },
    { id:'snowshoe', name:'Snowshoeing', items:['snowshoes','trek_poles','hike_boots','other'] },
    { id:'avalanche', name:'Avalanche safety', items:['beacon','probe','shovel','airbag','other'] }
  ]},
  { id:'bike', name:'Bike', icon:'🚵', sports:[
    { id:'mtb', name:'Mountain biking', items:['mtb','wheels','fork','shock','drivetrain','brakes','pedals','bike_helmet','fullface','bike_shoes','pads','bike_wear','bike_pack','bike_rack','other'] },
    { id:'road', name:'Road cycling', items:['road_bike','wheels','drivetrain','brakes','pedals','bike_helmet','bike_shoes','bike_wear','bike_rack','other'] },
    { id:'gravel', name:'Gravel / bikepacking', items:['gravel_bike','wheels','drivetrain','bike_helmet','bike_shoes','bike_pack','bike_wear','other'] },
    { id:'ebike', name:'E-bikes', items:['ebike','wheels','bike_helmet','bike_rack','other'] },
    { id:'bmx', name:'BMX / dirt jump', items:['bmx','wheels','bike_helmet','fullface','pads','other'] },
    { id:'kids_bike', name:'Kids’ bikes', items:['kids_bike','bike_helmet','pads','other'] }
  ]},
  { id:'water', name:'Water', icon:'🛶', sports:[
    { id:'canoe', name:'Canoeing', items:['canoe','canoe_paddle','pfd','dry_bag','other'] },
    { id:'kayak', name:'Kayaking', items:['ww_kayak','sea_kayak','rec_kayak','kayak_paddle','spray_skirt','pfd','drysuit','water_helmet','dry_bag','other'] },
    { id:'sup', name:'Stand-up paddleboarding', items:['sup','sup_paddle','leash','pfd','dry_bag','other'] },
    { id:'surf', name:'Surfing', items:['surfboard','wetsuit','leash','other'] }
  ]},
  { id:'climb', name:'Climb', icon:'🧗', sports:[
    { id:'rock', name:'Rock climbing', items:['climb_shoes','harness','rope','quickdraws','cams','belay','climb_helmet','chalk','other'] },
    { id:'boulder', name:'Bouldering', items:['climb_shoes','crash_pad','chalk','other'] },
    { id:'ice', name:'Ice climbing', items:['ice_tools','crampons','ice_screws','mtn_boots','harness','rope','climb_helmet','other'] },
    { id:'mountaineering', name:'Mountaineering', items:['mtn_boots','crampons','ice_tools','harness','rope','climb_helmet','backpack','other'] }
  ]},
  { id:'hike', name:'Hike & camp', icon:'🥾', sports:[
    { id:'hiking', name:'Hiking', items:['hike_boots','trail_shoes','daypack','trek_poles','outer_jacket','outer_pants','other'] },
    { id:'backpacking', name:'Backpacking', items:['backpack','tent','sleeping_bag','sleeping_pad','stove','water_filter','bear_can','trek_poles','other'] },
    { id:'camping', name:'Camping', items:['tent','sleeping_bag','sleeping_pad','stove','cooler','camp_chair','lantern','other'] },
    { id:'trailrun', name:'Trail running', items:['trail_shoes','run_vest','outer_jacket','other'] }
  ]},
  { id:'skate', name:'Skate', icon:'🛹', sports:[
    { id:'skateboard', name:'Skateboarding', items:['skateboard','skate_shoes','skate_helmet','skate_pads','other'] },
    { id:'inline', name:'Inline / roller skating', items:['inline_skates','skate_helmet','skate_pads','other'] },
    { id:'iceskate', name:'Ice skating', items:['ice_skates','skate_helmet','other'] }
  ]},
  { id:'fish', name:'Fishing', icon:'🎣', sports:[
    { id:'fishing', name:'Fishing', items:['rod','reel','waders','tackle','other'] },
    { id:'flyfish', name:'Fly fishing', items:['fly_rod','reel','waders','tackle','other'] }
  ]},
  { id:'moto', name:'Moto gear', icon:'🏍️', sports:[
    { id:'snowmobile', name:'Snowmobiling', items:['moto_helmet','moto_jacket','moto_pants','moto_boots','moto_gloves','moto_goggles','beacon','other'] },
    { id:'dirtbike', name:'Dirt biking', items:['moto_helmet','moto_jacket','moto_pants','moto_boots','moto_gloves','moto_goggles','moto_armour','other'] }
  ]}
];

// ---- Brand suggestions (typing anything else is fine).
G.BRANDS = {
  snow:['Atomic','Salomon','Rossignol','Völkl','K2','Head','Nordica','Tecnica','Blizzard','Black Crows','Faction','Line','Armada','Elan','Fischer','Dynafit','Scarpa','La Sportiva','Marker','Look','Tyrolia','Fritschi','G3','Black Diamond','Pomoca','Madshus','Burton','Jones','Lib Tech','GNU','Never Summer','Ride','Union','Spark R&D','Karakoram','Mammut','Ortovox','Pieps','Backcountry Access','Arc’teryx','Patagonia','Smith','Oakley','Giro','POC','Sweet Protection','MSR','Tubbs'],
  bike:['Specialized','Trek','Santa Cruz','Rocky Mountain','Norco','Kona','Giant','Yeti','Transition','Pivot','Ibis','Devinci','Commencal','YT','Canyon','Cannondale','Cervélo','Orbea','Marin','Chromag','We Are One','RockShox','Fox','SRAM','Shimano','DT Swiss','Industry Nine','Hope','Race Face','OneUp','Crankbrothers','Five Ten','Giro','POC','Troy Lee','Fox Racing','Leatt','Smith','Bell','Thule','Kuat','1UP USA'],
  water:['Wenonah','Nova Craft','Swift','Old Town','Esquif','Clipper','Mad River','Dagger','Pyranha','Jackson','Wavesport','Liquidlogic','Eddyline','Delta','Current Designs','Necky','Wilderness Systems','Perception','Werner','Aqua-Bound','Bending Branches','Badfish','Red Paddle Co','Starboard','Naish','NRS','Kokatat','Immersion Research','Astral','Stohlquist','Mustang Survival','Firewire','Channel Islands','Lost','O’Neill','Rip Curl','Xcel','Patagonia'],
  climb:['Black Diamond','Petzl','La Sportiva','Scarpa','Five Ten','Evolv','Tenaya','Mad Rock','Butora','Mammut','Edelrid','Sterling','Beal','DMM','Wild Country','Metolius','Totem','Camp','Grivel','Arc’teryx','Organic','Kilter'],
  hike:['Salomon','Merrell','La Sportiva','Scarpa','Lowa','Hoka','Altra','Arc’teryx','Osprey','Gregory','Deuter','Mystery Ranch','Hyperlite','Big Agnes','MSR','NEMO','Marmot','Mountain Hardwear','The North Face','Patagonia','Western Mountaineering','Feathered Friends','Therm-a-Rest','Sea to Summit','Jetboil','Katadyn','Sawyer','BearVault','Yeti','RTIC','Helinox','Black Diamond','Leki','MEC'],
  skate:['Element','Santa Cruz','Baker','Girl','Independent','Thunder','Spitfire','Bones','Vans','Nike SB','Rollerblade','K2','Powerslide','Bauer','CCM','Jackson','Riedell','Triple Eight'],
  fish:['Shimano','Daiwa','Penn','St. Croix','G. Loomis','Orvis','Sage','Redington','Echo','Simms','Abu Garcia','Ugly Stik'],
  moto:['Fox Racing','Troy Lee','Klim','Leatt','Alpinestars','Bell','Shoei','Arai','100%','Oakley','FXR','Castle X','Scott','Sidi','Gaerne']
};

G.CONDITIONS = [
  ['new', 'New', 'Never used. Tags or box if you have them.'],
  ['like_new', 'Like new', 'Used a few times, no real wear.'],
  ['good', 'Good', 'Normal wear, works perfectly.'],
  ['fair', 'Fair', 'Visible wear or small repairs, works fine.'],
  ['worn', 'Well used', 'Lots of wear — priced to match.']
];
G.USAGE = [['light', 'Light', 'A few days a season'], ['regular', 'Regular', 'Most weekends in season'], ['heavy', 'Heavy', 'Almost daily, rental or race use']];

// ---- Feet: everything is stored as mondo (foot length in cm). Approximate conversions.
G.footToMondo = function(unit, v){ v = Number(v); if (!v) return null; return unit === 'mondo' ? v : unit === 'usm' ? v + 18 : unit === 'usw' ? v + 16.5 : unit === 'eu' ? v - 15 : null; };
G.mondoLabel = function(m){
  if (m == null) return '';
  var r = function(x){ return Math.round(x * 2) / 2; };
  return 'Mondo ' + r(m) + ' · US M ' + r(m - 18) + ' / W ' + r(m - 16.5) + ' · EU ' + r(m + 15);
};

// ---- Makers: handmade goods (never food or drinks). Its own group, kept out of the used-gear picker.
// Category ids start with mk_ (the database checks that); items are added to G.ITEMS below.
G.MAKER = { id:'maker', name:'Makers', icon:'🧵', sports:[
  { id:'mk_gear', name:'Outdoor gear & bags', items:['mk_chalkbag', 'mk_pouch', 'mk_bag', 'mk_bikebag', 'mk_quilt', 'mk_gear_other'] },
  { id:'mk_dog', name:'Dog stuff', items:['mk_leash', 'mk_collar', 'mk_dogbed', 'mk_dog_other'] },
  { id:'mk_wear', name:'Knits & clothing', items:['mk_beanie', 'mk_gaiter', 'mk_mitts', 'mk_patch', 'mk_wear_other'] },
  { id:'mk_art', name:'Art, prints & stickers', items:['mk_print', 'mk_sticker', 'mk_card', 'mk_photo', 'mk_art_other'] },
  { id:'mk_home', name:'Home & camp', items:['mk_mug', 'mk_wood', 'mk_candle', 'mk_home_other'] },
  { id:'mk_jewel', name:'Jewellery', items:['mk_necklace', 'mk_earring', 'mk_ring', 'mk_jewel_other'] },
  { id:'mk_care', name:'Wax, soap & balms', items:['mk_wax', 'mk_balm', 'mk_soap', 'mk_care_other'] },
  { id:'mk_custom', name:'Repairs & custom work', items:['mk_repair', 'mk_custom', 'mk_custom_other'] }
] };
(function(){ var n = {
  mk_chalkbag:'Chalk bag', mk_pouch:'Pouch / stuff sack', mk_bag:'Bag / pack', mk_bikebag:'Bike bag', mk_quilt:'Quilt / hammock', mk_gear_other:'Other gear',
  mk_leash:'Leash', mk_collar:'Collar / harness', mk_dogbed:'Bed / blanket', mk_dog_other:'Other dog stuff',
  mk_beanie:'Beanie / toque', mk_gaiter:'Neck gaiter / scarf', mk_mitts:'Mitts / socks', mk_patch:'Patch / pin', mk_wear_other:'Other clothing',
  mk_print:'Print / poster', mk_sticker:'Stickers', mk_card:'Cards', mk_photo:'Photo print', mk_art_other:'Other art',
  mk_mug:'Mug / ceramics', mk_wood:'Woodwork', mk_candle:'Candle', mk_home_other:'Other home & camp',
  mk_necklace:'Necklace / pendant', mk_earring:'Earrings', mk_ring:'Ring / bracelet', mk_jewel_other:'Other jewellery',
  mk_wax:'Board / ski wax', mk_balm:'Balm / leather care', mk_soap:'Soap', mk_care_other:'Other care stuff',
  mk_repair:'Gear repair', mk_custom:'Custom build', mk_custom_other:'Other custom work' };
  Object.keys(n).forEach(function(k){ G.ITEMS[k] = [n[k], 'none', 'made']; }); })();
G.isMaker = function(grp){ return grp === 'maker'; };

G.sport = function(id){ var all = G.GROUPS.concat([G.MAKER]); for (var i = 0; i < all.length; i++) for (var j = 0; j < all[i].sports.length; j++) if (all[i].sports[j].id === id) return all[i].sports[j]; return null; };
G.group = function(id){ return id === 'maker' ? G.MAKER : G.GROUPS.filter(function(g){ return g.id === id; })[0] || null; };
G.item = function(id){ var x = G.ITEMS[id]; return x ? { id:id, name:x[0], size:x[1], shots:G.SHOTS[x[2]] || G.SHOTS.any, safety:x[3] ? G.SAFETY[x[3]] : null } : null; };
G.isBike = function(item){ return ['mtb','road_bike','gravel_bike','ebike','bmx','kids_bike'].indexOf(item) !== -1; };
})();
