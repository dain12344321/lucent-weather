const {test} = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
function harness(search = async()=>[], refresh = async()=>{}) {
  const elements = new Map();
  const node = () => ({children:[],value:"",hidden:false,disabled:false,listeners:{},attributes:{},style:{},dataset:{},setAttribute(k,v){this.attributes[k]=v;},removeAttribute(k){delete this.attributes[k];},toggleAttribute(k,v){this.attributes[k]=Boolean(v);},addEventListener(k,fn){this.listeners[k]=fn;},replaceChildren(...children){this.children=children;},append(...children){this.children.push(...children);},focus(){},scrollIntoView(){}});
  const get = id => {if(!elements.has(id))elements.set(id,node());return elements.get(id);};
  const ctx = {
    document:{getElementById:get,querySelector:()=>null,createElement:node,createElementNS:node,addEventListener(){},body:{dataset:{}}},
    window:{weather:{onUpdate(fn){ctx.update=fn;},onTick(){},settings:async()=>({unit:"F"}),search,refresh,hide(){}}},
    Hourly:require("./hourly"),Daylight:require("./daylight"),Solar:require("./solar"),
    WeatherIcons:{...require("./weather-icons"),graphic:()=>node()},SunCalc:require("./suncalc"),
    Lunar:{update(){}},Radar:{setPlace(){}},
    Date,Intl,setInterval(){},
  };
  vm.createContext(ctx);vm.runInContext(fs.readFileSync(require.resolve("./renderer.js"),"utf8"),ctx);
  return {ctx,get};
}
test("renderer preserves zero while displaying missing readings as unavailable",()=>{
  const {ctx}=harness();
  for(const value of [null,undefined,"",false,NaN]) {ctx.reading=value;assert.equal(vm.runInContext("value(reading)",ctx),"—");assert.equal(vm.runInContext("finite(reading)",ctx),null);}
  ctx.reading=0;assert.equal(vm.runInContext("value(reading)",ctx),0);assert.equal(vm.runInContext("finite(reading)",ctx),0);
});
test("editing a query discards late search results and permits another search",async()=>{
  let finish;const {get}=harness(()=>new Promise(resolve=>{finish=resolve;}));
  get("query").value="London";
  const pending=get("search-form").onsubmit({preventDefault(){}});
  assert.equal(get("search-button").disabled,true);
  get("query").value="Paris";get("query").listeners.input();
  assert.equal(get("search-button").disabled,false);
  finish([{label:"London, United Kingdom"}]);await pending;
  assert.equal(get("results").children.length,0);
});
test("an empty forecast after a failed first request enables retry controls",()=>{
  const {ctx,get}=harness();get("results").children.push({disabled:true});
  get("forecast").hidden=false;get("setup").hidden=true;
  ctx.update({error:"Connection unavailable",last:null});
  assert.equal(get("forecast").hidden,true);assert.equal(get("setup").hidden,false);
  assert.equal(get("results").children[0].disabled,false);assert.equal(get("search-button").disabled,false);
  assert.match(get("status").textContent,/Connection/);
});
test("astronomy and hourly inputs cannot manufacture missing events or duplicate hours",()=>{
  const Solar=require("./solar"), Lunar=require("./lunar"), Hourly=require("./hourly"), Daylight=require("./daylight");
  assert.equal(Solar.progress(null,100,50),null);assert.equal(Lunar.normalizePhase(null),null);
  assert.equal(Solar.condition(null),"Unavailable");assert.equal(Daylight.instant("2026-02-30T08:00","UTC"),null);
  const now=Date.parse("2026-09-06T12:00:00Z"),time=now/1000;
  const rows=Hourly.next({time:[time+3600,time,time],temperature_2m:[null,0,99]},now);
  assert.equal(rows.length,2);assert.equal(rows[0].temp,0);assert.equal(rows[1].temp,undefined);
});

test("a failed unit change restores the saved unit and preserves the active forecast", () => {
  const {ctx, get} = harness();
  const previous = {place:{name:"London"}, unit:"F", data:{current:{}, daily:{}}};
  get("unit").value = "C";
  ctx.update({error:"Cannot reach the weather service.", last:previous, selectionFailed:true});
  assert.equal(get("unit").value, "F");
  assert.equal(vm.runInContext("active.name", ctx), "London");
  assert.equal(get("status").textContent, "Cannot reach the weather service.");
});

test("nighttime sunset after midnight shows previous sunset, peak rain picks max, and stale days show fallback", () => {
  const {ctx, get} = harness();
  const baseMs = Date.parse("2026-09-06T02:00:00Z");
  const baseSec = baseMs / 1000;
  const sample = {
    place: {name: "Testville", label: "Testville, US", latitude: 40, longitude: 0},
    unit: "F",
    updated: baseMs,
    data: {
      timezone: "UTC",
      current: {temperature_2m: 60, apparent_temperature: 59, relative_humidity_2m: 50, weather_code: 0, wind_speed_10m: 5, is_day: 0},
      daily: {
        time: ["2026-09-05", "2026-09-06"],
        sunrise: ["2026-09-05T06:00", "2026-09-06T06:05"],
        sunset: ["2026-09-05T19:15", "2026-09-06T19:45"],
        weather_code: [0, 0],
        temperature_2m_max: [70, 72],
        temperature_2m_min: [50, 52],
        precipitation_probability_max: [10, 85],
      },
      hourly: {
        time: [baseSec, baseSec + 3600, baseSec + 7200],
        temperature_2m: [60, 61, 62],
        apparent_temperature: [59, 60, 61],
        relative_humidity_2m: [50, 55, 60],
        weather_code: [0, 61, 65],
        wind_speed_10m: [5, 6, 7],
        precipitation_probability: [45, 90, 55],
        is_day: [0, 0, 0],
      },
    },
  };
  ctx.sample = sample;
  ctx.preview = {now: new Date(baseMs)};
  vm.runInContext("render(sample, preview)", ctx);
  assert.equal(get("sunset").textContent, "7:15 PM");
  assert.equal(get("sunrise").textContent, "6:05 AM");
  assert.equal(get("hourly-summary").children[1].textContent, "90% at 3 AM");

  // All daily rows older than preview date -> fallback message appears
  ctx.preview = {now: new Date("2026-09-20T12:00:00Z")};
  vm.runInContext("render(sample, preview)", ctx);
  assert.equal(get("days").children.length, 1);
  assert.match(get("days").children[0].textContent, /Daily forecast unavailable/);
});

test("no-op refresh unlocks button and background updates do not clobber location search", async () => {
  const {ctx, get} = harness(async()=>[], async()=>undefined);
  const sample = {
    place: {name: "Testville", label: "Testville, US", latitude: 40, longitude: 0},
    unit: "F",
    updated: Date.parse("2026-09-06T12:00:00Z"),
    data: {
      timezone: "UTC",
      current: {temperature_2m: 70, apparent_temperature: 70, relative_humidity_2m: 40, weather_code: 0, wind_speed_10m: 5, is_day: 1},
      daily: {
        time: ["2026-09-06"],
        sunrise: ["2026-09-06T06:00"],
        sunset: ["2026-09-06T18:00"],
        weather_code: [0],
        temperature_2m_max: [75],
        temperature_2m_min: [55],
        precipitation_probability_max: [0],
      },
    },
  };
  ctx.update(sample);
  await get("refresh").onclick();
  assert.equal(get("refresh").disabled, false);
  assert.doesNotMatch(get("status").textContent, /Updating/);

  // Open setup/search and ensure background refresh does not overwrite search status or hide setup
  get("settings").onclick();
  get("status").textContent = "Choose your location below.";
  ctx.update({loading: true});
  assert.equal(get("setup").hidden, false);
  assert.equal(get("status").textContent, "Choose your location below.");
  ctx.update({error: "Offline", last: sample});
  assert.equal(get("setup").hidden, false);
  assert.equal(get("forecast").hidden, true);
  assert.equal(get("status").textContent, "Choose your location below.");
});
