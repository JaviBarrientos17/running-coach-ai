type Row = Record<string,any>;
export type Reader = (path:string,params?:Record<string,string>)=>Promise<unknown>;
export const today = () => new Intl.DateTimeFormat("en-CA",{timeZone:"Europe/Madrid",year:"numeric",month:"2-digit",day:"2-digit"}).format(new Date());
export function shift(day:string,n:number){const d=new Date(day+"T12:00:00Z");if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==day)throw Error("Invalid date");d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);}
export function range(start:string,end:string,max=31){shift(start,0);shift(end,0);const days=(Date.parse(end)-Date.parse(start))/86400000+1;if(days<1||days>max||end>today())throw Error("Choose a valid date range up to "+max+" days, not in the future");return days;}
export function rows(data:unknown):Row[]{if(Array.isArray(data))return data.filter(x=>x&&typeof x==="object"&&!Array.isArray(x));if(data&&typeof data==="object"){const r=data as Row;for(const k of ["data","activities","dailySleepSummaries","hrvSummaries"])if(Array.isArray(r[k]))return rows(r[k]);}throw Error("Unrecognized Garmin list format");}
const activitySearchPath = "/activitylist-service/activities/search/activities";
const treadmillType = "treadmill_running";
const isTreadmill = (type: unknown) => type === treadmillType || type === "treadmill";

function activityStart(row: Row): number {
  if (Number.isFinite(row.beginTimestamp)) return row.beginTimestamp;

  const start = row.startTimeGMT ?? row.startTimeLocal;
  if (typeof start !== "string") return -Infinity;

  const iso = start.replace(" ", "T");
  const parsed = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + "Z");
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

export async function recentRuns(read: Reader, limit: number, surface: "all" | "treadmill" = "all") {
  const params = { activityType: "running", start: "0", limit: String(limit) };
  const readRuns = async (filters: Record<string, string>) =>
    rows((await read(activitySearchPath, filters)) ?? []);
  const treadmill = () => readRuns({ ...params, activitySubType: treadmillType });
  const batches = surface === "treadmill"
    ? [await treadmill()]
    : await Promise.all([readRuns(params), treadmill()]);

  const seen = new Set<string>();
  // Prefer the subtype query's record when Garmin includes it in both results.
  return batches.reverse().flat().filter(row => {
    if (surface === "treadmill" && !isTreadmill(row.activityType?.typeKey)) return false;
    if (row.activityId == null) return true;
    const id = String(row.activityId);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  }).sort((a, b) => activityStart(b) - activityStart(a)).slice(0, limit);
}

const num=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
const round=(v:number)=>Math.round(v*100)/100;
export function activity(a:Row){const distance=num(a.distance),duration=num(a.duration), moving=num(a.movingDuration);
return {id:String(a.activityId??""),name:typeof a.activityName==="string"?a.activityName:null,date:typeof a.startTimeLocal==="string"?a.startTimeLocal:null,type:a.activityType?.typeKey??null,distanceKm:distance===null?null:round(distance/1000),durationSeconds:duration===null?null:Math.round(duration),movingSeconds:moving===null?null:Math.round(moving),paceSecondsPerKm:distance&&duration?Math.round(duration/(distance/1000)):null,avgHR:num(a.averageHR),maxHR:num(a.maxHR),cadence:num(a.averageRunningCadenceInStepsPerMinute),elevationGainM:num(a.elevationGain),trainingLoad:num(a.activityTrainingLoad),aerobicEffect:num(a.aerobicTrainingEffect),anaerobicEffect:num(a.anaerobicTrainingEffect),fastest5KSeconds:num(a.fastestSplit_5000),fastest10KSeconds:num(a.fastestSplit_10000)};}
export async function activities(read:Reader,start:string,end:string,kind?:string){range(start,end,92);const out:Row[]=[];let complete=false;for(let page=0;page<4;page++){const batch=rows(await read(activitySearchPath,{startDate:start,endDate:end,start:String(page*50),limit:"50",...(kind?{activityType:kind}:{})}));out.push(...batch);if(batch.length<50){complete=true;break;}}const unique=[...new Map(out.map(a=>[String(a.activityId),a])).values()];return {items:unique.map(activity),complete};}
export function summarize(items:ReturnType<typeof activity>[]){const runs=items.filter(a=>a.type&&/running|trail_run|treadmill/i.test(a.type)), strength=items.filter(a=>a.type&&/strength|weight_training/i.test(a.type));const treadmill=runs.filter(a=>isTreadmill(a.type));const km=runs.reduce((n,a)=>n+(a.distanceKm??0),0),secs=runs.reduce((n,a)=>n+(a.durationSeconds??0),0);const loads=items.map(a=>a.trainingLoad).filter((v):v is number=>v!==null);return {totalActivities:items.length,runningSessions:runs.length,treadmillSessions:treadmill.length,treadmillKm:round(treadmill.reduce((n,a)=>n+(a.distanceKm??0),0)),strengthSessions:strength.length,runningKm:round(km),runningMinutes:round(secs/60),weightedPaceSecondsPerKm:km>0&&runs.every(a=>a.distanceKm!==null&&a.durationSeconds!==null)?Math.round(secs/km):null,recordedTrainingLoadSum:loads.length?round(loads.reduce((a,b)=>a+b,0)):null,trainingLoadCoverage:loads.length+"/"+items.length,missingRunningDistance:runs.filter(a=>a.distanceKm===null).length,missingRunningDuration:runs.filter(a=>a.durationSeconds===null).length};}
export async function trends(read:Reader,end:string,days:number){const start=shift(end,1-days),prevEnd=shift(start,-1),prevStart=shift(prevEnd,1-days);const a=await activities(read,prevStart,end);const current=a.items.filter(x=>x.date&&x.date.slice(0,10)>=start&&x.date.slice(0,10)<=end),previous=a.items.filter(x=>x.date&&x.date.slice(0,10)>=prevStart&&x.date.slice(0,10)<=prevEnd);return {method:"Comparable inclusive calendar periods; recorded activities only",complete:a.complete,missingDates:a.items.filter(x=>!x.date).length,current:{start,end,...summarize(current)},previous:{start:prevStart,end:prevEnd,...summarize(previous)}};}
export function estimates(distanceKm:number,timeSeconds:number){if(!Number.isFinite(distanceKm)||distanceKm<=0||!Number.isFinite(timeSeconds)||timeSeconds<=0)throw Error("Invalid performance");return {method:"Riegel exponent 1.06, rough estimates for comparable maximal efforts; not Garmin predictions",reference:{distanceKm,timeSeconds},predictions:[5,10,21.0975].map(k=>({distanceKm:k,seconds:Math.round(timeSeconds*Math.pow(k/distanceKm,1.06))}))};}
export function bests(items:ReturnType<typeof activity>[]){const eligible=items.filter(a=>!isTreadmill(a.type));return [5,10].map(k=>{const values=eligible.flatMap(a=>{const s=k===5?a.fastest5KSeconds:a.fastest10KSeconds;return s&&s>0?[{seconds:Math.round(s),id:a.id,date:a.date}]:[]});values.sort((a,b)=>a.seconds-b.seconds);return {distanceKm:k,best:values[0]??null};});}
export async function recovery(read:Reader,day:string){const start=shift(day,-6);range(start,day);const specs:[string,string,Record<string,string>?][]=[["sleep","/sleep-service/sleep/dailySleepSummariesByDate",{startDate:start,endDate:day}],["hrv","/hrv-service/hrv/daily/"+start+"/"+day],["bodyBattery","/wellness-service/wellness/bodyBattery/reports/daily",{startDate:day,endDate:day}],["dailySummary","/usersummary-service/v2/dailysummaries",{startDate:start,endDate:day}]];const data:Row={};const failures:string[]=[];for(const [name,path,params] of specs){try{data[name]=await read(path,params);}catch{data[name]=null;failures.push(name);}}try{const a=await activities(read,start,day);data.training={...summarize(a.items),complete:a.complete};}catch{data.training=null;failures.push("training");}return {start,end:day,data,unavailable:failures,interpretation:"Use personal HRV baseline if supplied, sleep trends and recent load, not a medical assessment or Garmin Training Readiness. Missing values are not zero. Ask about soreness, illness and available days before prescribing hard training."};}
