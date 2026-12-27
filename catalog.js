// The shared list of things people like and businesses offer. Used by the app (index.html) and the admin app.
// Keys never change once shipped (people's ratings hang off them).
var CATS = [ ['food','Food'], ['drink','Drinks'], ['outdoor','Outdoors'], ['sport','Sports'], ['indoor','Indoors'], ['out','Going out'], ['vibe','Vibe'] ];
// Starter list: ~190 items. [key, label, category]. Keys never change once shipped (people's ratings hang off them).
var CATALOG = [
  // ---- food ----
  ['f:sushi','Sushi','food'],['f:pizza','Pizza','food'],['f:tacos','Tacos','food'],['f:thai','Thai','food'],['f:ramen','Ramen','food'],
  ['f:burgers','Burgers','food'],['f:pub','Pub food','food'],['f:veg','Vegetarian spots','food'],['f:brunch','Brunch','food'],
  ['f:pho','Pho','food'],['f:vietnamese','Vietnamese','food'],['f:indian','Indian','food'],['f:curry','Curry','food'],['f:koreanbbq','Korean BBQ','food'],
  ['f:dimsum','Dim sum','food'],['f:chinese','Chinese','food'],['f:dumplings','Dumplings','food'],['f:hotpot','Hot pot','food'],['f:izakaya','Izakaya / small plates','food'],
  ['f:pasta','Italian / pasta','food'],['f:mexican','Mexican','food'],['f:burritos','Burritos','food'],['f:bbq','Smokehouse BBQ','food'],['f:wings','Wings','food'],
  ['f:steak','Steakhouse','food'],['f:seafood','Seafood','food'],['f:fishchips','Fish and chips','food'],['f:poutine','Poutine','food'],['f:deli','Sandwiches / deli','food'],
  ['f:bakery','Bakery / pastries','food'],['f:icecream','Ice cream','food'],['f:donuts','Donuts','food'],['f:greek','Greek','food'],['f:mideast','Middle Eastern','food'],
  ['f:falafel','Falafel / shawarma','food'],['f:med','Mediterranean','food'],['f:tapas','Tapas','food'],['f:french','French bistro','food'],['f:salad','Salad bowls / healthy','food'],
  ['f:vegan','Vegan spots','food'],['f:breakfast','Big breakfast','food'],['f:foodtruck','Food trucks','food'],['f:potluck','Potluck','food'],['f:fondue','Fondue','food'],
  ['f:dinnerparty','Home dinner party','food'],['f:soup','Soup and bread','food'],['f:chicken','Fried chicken','food'],['f:noodles','Noodle shop','food'],
  // ---- drinks ----
  ['d:coffee','Coffee','drink'],['d:beer','Beer / brewery','drink'],['d:tea','Tea','drink'],['d:cocktails','Cocktails','drink'],['d:nonalc','Alcohol-free night','drink'],
  ['d:wine','Wine','drink'],['d:cider','Cider','drink'],['d:whisky','Whisky / spirits','drink'],['d:hotchoc','Hot chocolate','drink'],['d:smoothie','Smoothies / juice','drink'],
  ['d:bubble','Bubble tea','drink'],['d:kombucha','Kombucha','drink'],['d:mocktail','Mocktails','drink'],['d:distillery','Distillery tour','drink'],['d:espresso','Espresso bar','drink'],
  ['d:ciderhouse','Cidery / winery visit','drink'],
  // ---- outdoors ----
  ['a:hiking','Hiking','outdoor'],['a:snow','Skiing / snowboarding','outdoor'],['a:climbing','Climbing','outdoor'],['a:biking','Biking','outdoor'],['a:bbq','Backyard hangout','outdoor'],
  ['a:camping','Camping','outdoor'],['a:trailrun','Trail running','outdoor'],['a:mtb','Mountain biking','outdoor'],['a:backcountry','Backcountry skiing','outdoor'],
  ['a:xc','Cross-country skiing','outdoor'],['a:snowshoe','Snowshoeing','outdoor'],['a:kayak','Kayaking / canoeing','outdoor'],['a:sup','Paddleboarding','outdoor'],
  ['a:swim','Swimming / lake day','outdoor'],['a:hotsprings','Hot springs','outdoor'],['a:fishing','Fishing','outdoor'],['a:firepit','Fire pit','outdoor'],['a:picnic','Picnic','outdoor'],
  ['a:skate','Ice skating','outdoor'],['a:sled','Sledding / tubing','outdoor'],['a:discgolf','Disc golf','outdoor'],['a:forage','Foraging / berry picking','outdoor'],
  ['a:roadtrip','Road trip','outdoor'],['a:drive','Scenic drive','outdoor'],['a:stars','Stargazing','outdoor'],['a:sunset','Sunset walk','outdoor'],['a:dogwalk','Dog walk','outdoor'],
  ['a:beach','Beach day','outdoor'],['a:birding','Birding / wildlife','outdoor'],['a:garden','Gardening','outdoor'],['a:ski-touring','Ski touring / splitboarding','outdoor'],
  ['a:rafting','Rafting','outdoor'],['a:horse','Horseback riding','outdoor'],['a:viaferrata','Via ferrata','outdoor'],['a:farmwalk','Farm / orchard visit','outdoor'],
  // ---- sports ----
  ['s:pickleball','Pickleball','sport'],['s:tennis','Tennis','sport'],['s:soccer','Soccer','sport'],['s:basketball','Basketball','sport'],['s:volleyball','Volleyball','sport'],
  ['s:ultimate','Ultimate frisbee','sport'],['s:gym','Gym session','sport'],['s:running','Running','sport'],['s:bowling','Bowling','sport'],['s:minigolf','Mini golf','sport'],
  ['s:golf','Golf','sport'],['s:curling','Curling','sport'],['s:hockey','Pick-up hockey','sport'],['s:skatepark','Skateboarding','sport'],['s:boulder','Bouldering gym','sport'],
  ['s:swimlaps','Lap swim','sport'],['s:spin','Spin / fitness class','sport'],['s:badminton','Badminton','sport'],['s:baseball','Baseball / softball','sport'],['s:martial','Martial arts','sport'],
  // ---- indoors ----
  ['a:boardgames','Board games','indoor'],['a:movies','Movies','indoor'],['a:yoga','Yoga','indoor'],['a:cook','Cooking together','indoor'],['a:cards','Card games','indoor'],
  ['a:videogames','Video games','indoor'],['a:puzzle','Puzzle night','indoor'],['a:bake','Baking','indoor'],['a:pottery','Pottery / ceramics','indoor'],['a:paint','Painting / art night','indoor'],
  ['a:crafts','Crafts','indoor'],['a:bookstore','Bookstore browse','indoor'],['a:museum','Museum / gallery','indoor'],['a:thrift','Thrift shopping','indoor'],['a:sauna','Sauna / spa','indoor'],
  ['a:hottub','Hot tub night','indoor'],['a:game','Watch the game','indoor'],['a:movienight','Movie marathon','indoor'],['a:library','Library / study together','indoor'],['a:arcade','Arcade','indoor'],
  ['a:escape','Escape room','indoor'],['a:danceclass','Dance class','indoor'],['a:workshop','Workshop / class','indoor'],['a:jam','Jam session at home','indoor'],['a:bookclub','Book club','indoor'],
  // ---- going out ----
  ['a:music','Live music','out'],['o:karaoke','Karaoke','out'],['o:trivia','Trivia night','out'],['o:comedy','Comedy show','out'],['o:theatre','Theatre','out'],
  ['o:openmic','Open mic','out'],['o:dancing','Dancing','out'],['o:patio','Patio drinks','out'],['o:barhop','Bar hop','out'],['o:festival','Festival','out'],
  ['o:market','Farmers / night market','out'],['o:concert','Big concert','out'],['o:dj','DJ night','out'],['o:pub','Pub night','out'],['o:cinema','Cinema','out'],
  ['o:sportsbar','Sports bar','out'],['o:fireworks','Fireworks / community event','out'],['o:art','Art walk','out'],
  // ---- vibe ----
  ['v:early','Early starts','vibe'],['v:late','Late nights','vibe'],['v:small','Small group','vibe'],['v:big','Big crowd','vibe'],['v:cheap','Keep it cheap','vibe'],
  ['v:splurge','Treat ourselves','vibe'],['v:chill','Low-key and chill','vibe'],['v:active','Active and sweaty','vibe'],['v:spont','Spontaneous','vibe'],['v:planned','Planned ahead','vibe'],
  ['v:dog','Dog-friendly','vibe'],['v:kid','Kid-friendly','vibe'],['v:quiet','Quiet spot','vibe'],['v:loud','Loud and lively','vibe'],['v:near','Close to home','vibe'],['v:drive','Worth a drive','vibe']
];

// ---- more starter items (v3.5) ----
CATALOG.push.apply(CATALOG, [
  // food
  ['f:ethiopian','Ethiopian','food'],['f:peruvian','Peruvian','food'],['f:caribbean','Caribbean / jerk','food'],['f:southern','Southern comfort food','food'],['f:cajun','Cajun / Creole','food'],
  ['f:german','German / schnitzel','food'],['f:easteuro','Pierogi / Eastern European','food'],['f:filipino','Filipino','food'],['f:malaysian','Malaysian / Indonesian','food'],['f:nepali','Nepali / Tibetan momos','food'],
  ['f:korean','Korean home cooking','food'],['f:poke','Poke bowls','food'],['f:crepes','Crepes','food'],['f:waffles','Waffles','food'],['f:pancakes','Pancake house','food'],['f:bagels','Bagels','food'],
  ['f:gelato','Gelato','food'],['f:cakes','Cake / dessert café','food'],['f:chocolate','Chocolate shop','food'],['f:oysters','Oysters / raw bar','food'],['f:subs','Subs','food'],['f:hotdogs','Hot dogs','food'],
  ['f:buffet','Buffet','food'],['f:tasting','Tasting menu','food'],['f:fastfood','Fast food (guilty pleasure)','food'],['f:charcuterie','Cheese and charcuterie','food'],['f:ricebowl','Rice bowls','food'],['f:wraps','Wraps','food'],
  // drinks
  ['d:matcha','Matcha','drink'],['d:chai','Chai','drink'],['d:mimosa','Brunch mimosas','drink'],['d:sake','Sake','drink'],['d:margarita','Margaritas','drink'],['d:craftsoda','Craft soda','drink'],
  ['d:seltzer','Hard seltzer','drink'],['d:milkshake','Milkshakes','drink'],['d:coldbrew','Cold brew','drink'],['d:lemonade','Lemonade stand','drink'],
  // outdoors
  ['a:iceclimb','Ice climbing','outdoor'],['a:fatbike','Fat biking','outdoor'],['a:ebike','E-biking','outdoor'],['a:gravel','Gravel riding','outdoor'],['a:roadbike','Road cycling','outdoor'],
  ['a:lakecabin','Cabin weekend','outdoor'],['a:glamping','Glamping','outdoor'],['a:backpacking','Backpacking (overnight)','outdoor'],['a:peakbag','Peak bagging','outdoor'],['a:scramble','Scrambling','outdoor'],
  ['a:trailwork','Trail work / volunteer day','outdoor'],['a:cleanup','Community clean-up','outdoor'],['a:sunrise','Sunrise hike','outdoor'],['a:fall','Fall colours walk','outdoor'],['a:waterfall','Waterfall visit','outdoor'],
  ['a:viewpoint','Viewpoint / lookout','outdoor'],['a:bonfire','Bonfire','outdoor'],['a:float','River float','outdoor'],['a:sail','Sailing','outdoor'],['a:skateski','Skate skiing','outdoor'],
  ['a:nightski','Night skiing','outdoor'],['a:geocache','Geocaching','outdoor'],['a:orienteer','Orienteering','outdoor'],['a:slackline','Slacklining','outdoor'],['a:outyoga','Outdoor yoga','outdoor'],['a:coldplunge','Cold plunge','outdoor'],
  // sports
  ['s:crossfit','CrossFit / bootcamp','sport'],['s:pilates','Pilates','sport'],['s:rowing','Rowing / dragon boat','sport'],['s:squash','Squash','sport'],['s:tabletennis','Table tennis','sport'],['s:darts','Darts','sport'],
  ['s:billiards','Pool / billiards','sport'],['s:axe','Axe throwing','sport'],['s:archery','Archery','sport'],['s:rugby','Rugby','sport'],['s:cornhole','Cornhole / lawn games','sport'],['s:dodgeball','Dodgeball','sport'],
  // indoors
  ['a:dnd','D&D / tabletop RPG','indoor'],['a:winenight','Wine night in','indoor'],['a:karaokehome','Karaoke at home','indoor'],['a:lego','Lego / building','indoor'],['a:knit','Knitting circle','indoor'],
  ['a:sew','Sewing / mending','indoor'],['a:wood','Woodworking','indoor'],['a:photo','Photo outing','indoor'],['a:meditate','Meditation','indoor'],['a:tv','TV series binge','indoor'],['a:anime','Anime night','indoor'],
  ['a:horror','Horror movie night','indoor'],['a:docs','Documentary night','indoor'],['a:podcast','Podcast club','indoor'],['a:language','Language exchange','indoor'],['a:lecture','Talk / lecture','indoor'],
  ['a:volunteer','Volunteering','indoor'],['a:clothswap','Clothing swap','indoor'],['a:mealprep','Meal prep together','indoor'],['a:preserve','Canning / preserving','indoor'],['a:homebrew','Home brewing','indoor'],
  ['a:ferment','Fermenting','indoor'],['a:vinyl','Vinyl listening','indoor'],['a:drawing','Sketching','indoor'],['a:cowork','Cowork / work side by side','indoor'],['a:diy','DIY project','indoor'],
  // going out
  ['o:openair','Outdoor movie','out'],['o:artshow','Gallery opening','out'],['o:readings','Poetry / book reading','out'],['o:foodfest','Food festival','out'],['o:beerfest','Beer festival','out'],
  ['o:craftfair','Craft fair','out'],['o:bingo','Bingo','out'],['o:localgame','Local sports game','out'],['o:danceclass','Swing / salsa night','out'],['o:tasting','Tasting event','out'],
  ['o:fair','Fall fair','out'],['o:parade','Parade','out'],['o:brewtour','Brewery tour','out'],['o:housparty','House party','out'],['o:openjam','Open jam','out'],['o:lights','Lights / holiday market','out'],
  // vibe
  ['a:poker','Poker night','indoor'],['a:tcg','Magic / trading card games','indoor'],['a:partygames','Party games (charades, Jackbox)','indoor'],
  ['v:outside','Outside if possible','vibe'],['v:cozy','Cozy indoors','vibe'],['v:newthings','Try something new','vibe'],['v:regulars','Our usual spot','vibe'],['v:early9','Done by 9','vibe'],
  ['v:allday','All-day adventure','vibe'],['v:short','Short and sweet','vibe'],['v:vegfriendly','Veg-friendly','vibe'],['v:dryfriendly','Alcohol-free friendly','vibe'],['v:easy','Easy terrain / accessible','vibe'],['v:rainproof','Rain-proof','vibe']
]);

// ---- Ratings and allergies (shared by Friend Calendar and the ActionSync profile page) ----
var LEVELS = [ [-2,'No way','Hard no'], [-1,'Nah','Dislike'], [1,'Like','Like'], [2,'Love','Love'] ];
// Allergies and avoids: a separate list from likes/dislikes, with 3 severities.
//  allergy = a real allergy or intolerance (the app steers away from it and says so)
//  avoid   = won't eat it           prefer  = would rather not
var SEVS = [ ['allergy','Allergy'], ['avoid','Avoid'], ['prefer','Prefer not'] ];
var AVOID_PRESETS = [   // [key, label, group]   group: allergen | skip | diet
  ['peanuts','Peanuts','allergen'],['treenuts','Tree nuts','allergen'],['shellfish','Shellfish','allergen'],['fish','Fish','allergen'],
  ['dairy','Dairy','allergen'],['gluten','Gluten','allergen'],['egg','Eggs','allergen'],['soy','Soy','allergen'],['sesame','Sesame','allergen'],
  ['mustard','Mustard','allergen'],['sulphites','Sulphites','allergen'],['lactose','Lactose','allergen'],['corn','Corn','allergen'],['coconut','Coconut','allergen'],
  ['olives','Olives','skip'],['bluecheese','Blue cheese','skip'],['cilantro','Cilantro','skip'],['mushrooms','Mushrooms','skip'],
  ['onions','Onions','skip'],['spicy','Spicy food','skip'],['pork','Pork','skip'],['beef','Beef','skip'],['alcohol','Alcohol','skip'],
  ['chicken','Chicken','skip'],['lamb','Lamb','skip'],['anchovies','Anchovies','skip'],['garlic','Garlic','skip'],['tomato','Tomatoes','skip'],
  ['peppers','Bell peppers','skip'],['eggplant','Eggplant','skip'],['avocado','Avocado','skip'],['pineapple','Pineapple on pizza','skip'],['mayo','Mayo','skip'],
  ['rawfish','Raw fish','skip'],['organ','Organ meats','skip'],['cheese','Cheese','skip'],['caffeine','Caffeine','skip'],['sweet','Very sweet food','skip'],
  ['seeds','Seeds','skip'],['tofu','Tofu','skip'],['bananas','Bananas','skip'],['licorice','Licorice','skip'],['fried','Deep-fried food','skip'],
  ['vegetarian','Vegetarian','diet'],['vegan','Vegan','diet'],['halal','Halal','diet'],['nopork','No pork','diet']
];
