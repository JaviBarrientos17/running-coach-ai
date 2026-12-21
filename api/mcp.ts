import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { activeSession, unauthorized, OWNER } from "../lib/oauth.js";
import { enforceLimit, ipOf, handleLimit } from "../lib/ratelimit.js";
import { getRedis } from "../lib/redis.js";
import { z } from "zod";
import { today, range, activities, trends, estimates, bests, recovery, recentRuns, shift } from "../lib/coach.js";
const base = "https://personal.connectapi.garmin.com";
let token = "", expires = 0;
class GarminError extends Error {
 constructor(public stage: "token"|"data", public code: string, public status?: number) {
  super("Garmin "+stage+": "+code+(status ? " (HTTP "+status+")" : ""));
 }
}
async function authenticate() {
 if (token && Date.now() < expires) return token;
 const key = process.env.GARMIN_API_KEY?.trim();
 if (!key) throw new GarminError("token","missing_api_key");
 let r: Response;
 try {
  r=await fetch(base+"/personalapitoken-service/personal-api/personal-api-key/token",{
   method:"POST",headers:{Authorization:"ApiKey "+key,Accept:"*/*"},redirect:"error",signal:AbortSignal.timeout(15000)
  });
 } catch(e) {throw new GarminError("token",e instanceof Error && (e.name==="TimeoutError" || e.name==="AbortError")?"timeout":"network_error");}
 if(!r.ok) throw new GarminError("token","http_error",r.status);
 let raw:string;
 try{raw=(await r.text()).trim();}catch{throw new GarminError("token","response_read_error",r.status);}
 if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(raw))throw new GarminError("token","unexpected_token_format",r.status);
 let exp:number;
 try{
  exp=JSON.parse(Buffer.from(raw.split(".")[1],"base64url").toString("utf8")).exp;
  if(typeof exp!=="number"||!Number.isFinite(exp)||exp*1000<=Date.now())throw Error();
 }catch{throw new GarminError("token","invalid_or_expired_jwt",r.status);}
 token=raw;
 expires=Math.min(exp*1000-60000,Date.now()+23*3600000);
 return token;
}
async function read(path:string, params:Record<string,string> = {}) {
 await enforceLimit("garmin",OWNER);
 const url = new URL(path,base);
 for(const [k,v] of Object.entries(params)) url.searchParams.set(k,v);
 for(let i=0;i<2;i++){
 const access=await authenticate();
 let r:Response;
 try{r=await fetch(url,{headers:{Authorization:"Bearer "+access,Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(15000)});}catch(e){throw new GarminError("data",e instanceof Error&&(e.name==="TimeoutError"||e.name==="AbortError")?"timeout":"network_error");}
 if(r.status===401 && i===0){token="";expires=0;continue;}
 if(!r.ok) throw new GarminError("data","http_error",r.status);
 try{const raw=await r.text();return raw?JSON.parse(raw):null;}catch{throw new GarminError("data","invalid_response",r.status);}
 }
 throw Error("Garmin authentication failed");
}
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const result=(data:unknown)=>({content:[{type:"text" as const,text:JSON.stringify({source:"Garmin Connect",data})}]});
export default async function handler(req:any,res:any){
 res.setHeader("Cache-Control","no-store");
 try {
   const auth = req.headers.authorization;
   const bearer = typeof auth === "string" ? /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(auth)?.[1] : undefined;
   if(!bearer){await enforceLimit("anonymous",ipOf(req));return unauthorized(res);}
   const session=await activeSession("access",bearer);
   if(!session){await enforceLimit("anonymous",ipOf(req));return unauthorized(res);}
   // One chat client exhausting its MCP quota must not lock out the other.
   await enforceLimit("mcp",session.clientId);
 } catch(e){if(!handleLimit(e,res))res.status(503).json({error:"temporarily_unavailable"});return;}
 if(req.method!=="POST"){res.setHeader("Allow","POST");res.status(405).end();return;}
 const s=new McpServer({name:"running-coach-ai",version:"0.3.0"});
 s.tool("get_running_activities", "Recent running activities, including outdoor and treadmill runs", {
   limit: z.number().int().min(1).max(50).default(10),
   surface: z.enum(["all", "treadmill"]).default("all").describe("Select treadmill for treadmill runs only"),
 }, async ({limit, surface}) => result(await recentRuns(read, limit, surface)));
 s.tool("get_activity_details","Activity details",{id:z.string().regex(/^\d+$/)},async({id})=>result(await read("/activity-service/activity/"+id)));
 s.tool("get_hrv","Daily HRV",{day:date},async({day})=>result(await read("/hrv-service/hrv/"+day)));
 s.tool("get_heart_rate_zones","Heart rate zones",{},async()=>result(await read("/biometric-service/heartRateZones/v2")));
 s.tool("get_daily_summary","Wellness daily summaries",{day:date},async({day})=>result(await read("/usersummary-service/v2/dailysummaries",{startDate:day,endDate:day})));
 const window={start:date,end:date};
 const rangeRead=async(path:string,start:string,end:string)=>{range(start,end);return result(await read(path,{startDate:start,endDate:end}));};
 s.tool("get_sleep","Garmin sleep summaries; dates refer to wake-up day",{...window},async({start,end})=>rangeRead("/sleep-service/sleep/dailySleepSummariesByDate",start,end));
 s.tool("get_body_battery","Garmin Body Battery daily reports",{...window},async({start,end})=>rangeRead("/wellness-service/wellness/bodyBattery/reports/daily",start,end));
 s.tool("get_hrv_trend","Garmin HRV history and personal baseline when available",{...window},async({start,end})=>{range(start,end);return result(await read("/hrv-service/hrv/daily/"+start+"/"+end));});
 s.tool("get_vo2_max","Garmin recorded VO2 max history",{...window},async({start,end})=>{range(start,end);return result(await read("/metrics-service/metrics/maxmet/daily/"+start+"/"+end));});
 s.tool("get_daily_heart_rate","Daily heart rate data including resting HR if supplied",{day:date},async({day})=>{range(day,day);return result(await read("/wellness-service/wellness/dailyHeartRate",{date:day}));});
 s.tool("get_training_history","Outdoor and treadmill running, strength and other activities in date range; up to 200 activities",{...window},async({start,end})=>result(await activities(read,start,end)));
 s.tool("get_training_trends","Compare consecutive 7 or 30 day periods, running and strength, recorded load and volume",{end:date.optional(),days:z.union([z.literal(7),z.literal(30)]).default(7)},async({end,days})=>result(await trends(read,end??shift(today(),-1),days)));
 s.tool("get_recovery_summary","Combine sleep, HRV, Body Battery, daily health and recent training for coaching; not a medical assessment",{day:date.optional()},async({day})=>result(await recovery(read,day??today())));
 s.tool("compare_activities","Compare two Garmin activities using their returned details",{first:z.string().regex(/^\d+$/),second:z.string().regex(/^\d+$/)},async({first,second})=>result({first:await read("/activity-service/activity/"+first),second:await read("/activity-service/activity/"+second),interpretation:"Compare pace, distance, elevation, HR and conditions only when available; distinguish training from racing. For treadmill runs, use recorded distance and pace, account for calibration, and compare heart rate or cadence when available. Only compare incline or elevation if both sessions contain comparable measurements."}));
 s.tool("get_activity_workouts","Garmin workout details including strength data if supplied",{id:z.string().regex(/^\d+$/)},async({id})=>result(await read("/activity-service/activity/"+id+"/workouts")));
 s.tool("get_personal_bests","Best recorded non-treadmill 5K and 10K splits within requested period, not official lifetime records",{...window},async({start,end})=>{const a=await activities(read,start,end,"running");return result({start,end,complete:a.complete,bests:bests(a.items)});});
 s.tool("predict_race_times","Estimate 5K, 10K, half marathon from a recent maximal race result; Riegel model, not Garmin forecast",{distanceKm:z.number().min(1).max(42.2),timeSeconds:z.number().min(60).max(86400)},async({distanceKm,timeSeconds})=>({content:[{type:"text" as const,text:JSON.stringify({source:"Running Coach AI calculated estimate",data:estimates(distanceKm,timeSeconds)})}]}));
 s.tool("get_adaptive_plan_context","Collect recovery and training history for a personalized plan; ask about goals and availability, never assume readiness",{day:date.optional(),goal:z.string().max(200).default("Improve 10K"),runningDays:z.number().int().min(1).max(7).optional(),strengthDays:z.number().int().min(0).max(7).optional()},async({day,goal,runningDays,strengthDays})=>{const end=day??today();return result({goal,runningDays:runningDays??null,strengthDays:strengthDays??null,recovery:await recovery(read,end),planningInstructions:"Use actual history, perceived effort, constraints and goals; no rigid volume increases; easy running first; separate hard runs and demanding leg strength as practical. Do not prescribe hard work when recovery is uncertain or symptoms present. Provide a plan in chat, do not claim to send it to Garmin."});});
 s.tool("check_connection","Verify authenticated MCP, Redis and Garmin token exchange without exposing credentials",{},async()=>{
   let redis=false,garminToken=false,garminData=false;
   let diagnostic: {stage:string;code:string;status?:number}|null=null;
   try{redis=(await getRedis().ping())==="PONG";}catch{}
   try{
    await enforceLimit("garmin",OWNER);
    await authenticate();
    garminToken=true;
    await read("/activitylist-service/activities/search/activities",{start:"0",limit:"1",activityType:"running"});
    garminData=true;
   }catch(e){
    diagnostic=e instanceof GarminError?{stage:e.stage,code:e.code,...(e.status?{status:e.status}:{})}:{stage:"check",code:"rate_limit_or_internal_error"};
   }
   const features:Record<string,{ok:boolean;status?:number;code?:string}>={};
   if(garminData){
    const end=shift(today(),-1),start=shift(end,-6);
    const checks:[string,()=>Promise<unknown>][]=[
     ["sleep",()=>read("/sleep-service/sleep/dailySleepSummariesByDate",{startDate:start,endDate:end})],
     ["bodyBattery",()=>read("/wellness-service/wellness/bodyBattery/reports/daily",{startDate:end,endDate:end})],
     ["hrvTrend",()=>read("/hrv-service/hrv/daily/"+start+"/"+end)],
     ["vo2Max",()=>read("/metrics-service/metrics/maxmet/daily/"+start+"/"+end)],
     ["heartRate",()=>read("/wellness-service/wellness/dailyHeartRate",{date:end})],
     ["dailySummary",()=>read("/usersummary-service/v2/dailysummaries",{startDate:start,endDate:end})],
     ["trainingHistory",()=>activities(read,start,end)],
     ["treadmillActivities",async()=>(await recentRuns(read,1,"treadmill"))[0]??null]
    ];
    await Promise.all(checks.map(async([name,fn])=>{try{const data=await fn();features[name]={ok:true,...(data===null?{code:"no_data"}:{})};}catch(e){features[name]=e instanceof GarminError?{ok:false,code:e.code,...(e.status?{status:e.status}:{})}:{ok:false,code:"rate_limit_or_internal_error"};}}));
   }
   return result({mcp:true,redis,garminToken,garminData,diagnostic,features,version:"0.3.0"});

 });
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
 try {await s.connect(transport);await transport.handleRequest(req,res,req.body);}
 finally {await transport.close();await s.close();}
}
