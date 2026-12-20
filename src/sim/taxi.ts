import {dist,type Vec} from './geo';
import {profile} from './parking';
import {apronEntries,permittedEntries,runwayAccess,surface,taxiNetwork} from './surface';
import type {RunwayEnd} from './airspace';
import type {Aircraft} from './types';
import {spellChars} from './phraseology';

const {points,ids,graph,stopBars,entries,intermediate}=taxiNetwork;
const names=new Set(surface.taxiways.map(t=>t.name.toUpperCase()).filter(Boolean));
const entryNames=new Set(entries.values());
const match=(label:string,target:string)=>label===target||label.startsWith(target+' ');
const at=(node:number,target:string)=>target==='HP'+node && intermediate.has(node) ||
  entries.get(node)===target || graph[node].some(e=>match(e.label.toUpperCase(),target));
export interface TaxiPlan {
  route:Vec[];
  via:string[];
  destination:string;
  entry?:string;
  intersection:string;
  after?:Vec[];
  afterVia?:string[];
  hold?:string;
  resume?:Vec[];
  end:Vec;
}

interface State {
  node:number;
  leg:number;
  crossed:boolean;
  cost:number;
  parent?:State;
  label:string;
}

// Search the mapped centre lines in (node, next requested leg, apron crossing)
// space. A path cannot double back to tick off a requested taxiway.
function search(start:number,goal:number,via:string[],limit:string|undefined,gate:string|undefined,
  cross:boolean,ac:Aircraft,r:RunwayEnd,blocked:Set<Vec>){
  const dep=ac.kind==='dep';
  const {span,category}=profile(ac.type);
  const allowed=permittedEntries(r,span,dep,category==='light');
  const best=new Map<number,number>();
  const queue:State[]=[];
  function push(s:State){
    const key=(2*s.leg+Number(s.crossed))*points.length+s.node;
    if((best.get(key)??Infinity)<=s.cost)return;
    best.set(key,s.cost);
    let lo=0,hi=queue.length;
    while(lo<hi){
      const mid=(lo+hi)>>1;
      if(queue[mid].cost>s.cost)lo=mid+1;else hi=mid;
    }
    queue.splice(lo,0,s);
  }
  push({node:start,leg:0,crossed:!cross,cost:0,label:''});
  while(queue.length){
    const s=queue.pop()!;
    if(s.node===goal){
      if(s.crossed && s.leg===via.length+Number(!!limit)){
        const steps:State[]=[];
        for(let p:State|undefined=s;p?.parent;p=p.parent)steps.push(p);
        return steps.reverse();
      }
      continue;
    }
    edge:for(const e of graph[s.node]){
      if(span>e.limit || (stopBars.has(e.to)&&e.to!==goal) || blocked.has(points[e.to]))continue;
      for(let p:State|undefined=s;p;p=p.parent)if(p.node===e.to)continue edge;
      const entry=entries.get(e.to);
      if(entry && (s.crossed||!allowed.has(entry)||gate && gate!==entry))continue;
      const label=e.label.toUpperCase();
      let leg=s.leg;
      if(leg<via.length && match(label,via[leg]))leg++;
      if(limit && leg===via.length && at(e.to,limit))leg++;
      const forward=(points[e.to].x-points[s.node].x)*(r.course<180?1:-1);
      const against=/^[MT]$/.test(e.name)?forward<0:/^[NS]$/.test(e.name)&&forward>0;
      const requested=via.some(v=>match(label,v));
      const cost=s.cost+e.length*(requested?1:against?6:1.15)+(label && label!==s.label && !requested?0.035:0);
      push({node:e.to,leg,crossed:s.crossed||!!entry,cost,parent:s,label});
    }
  }
}

function labels(steps:State[]){
  const result:string[]=[];
  for(const s of steps)if(s.label&&result.at(-1)!==s.label)result.push(s.label);
  return result;
}

function stopBefore(start:Vec,route:Vec[],index:number){
  // Use the nearest mapped intermediate bar on the inbound link. Where none
  // is mapped, stop 45 m before the junction on its actual approach geometry.
  let back=0;
  for(let i=index;i>=0;i--){
    const a=route[i],b=i?route[i-1]:start;
    const length=dist(a,b);
    if(i<index && intermediate.has(ids.get(a)!) && back>0.005)return i+1;
    if(back+length>=45/1852){
      const t=(45/1852-back)/length;
      route.splice(i,0,{x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t});
      return i+1;
    }
    back+=length;
  }
  return 0;
}

export function taxiPhrase(plan:TaxiPlan){
  const dest=plan.hold??plan.destination;
  const words=(dest.startsWith('SHORT OF ')?'hold ':'taxi to ')+dest;
  const via=plan.via.length?' via '+plan.via.join(' '):'';
  const text=words+via;
  return {text,spoken:text.replace(/\b(?:HP|[A-Z])?\d+[A-Z]?\b|\b[A-Z]\b/g,spellChars)};
}

export function planTaxi(ac:Aircraft,r:RunwayEnd,input:string):TaxiPlan|string {
  const f=ac.local!;
  if(!f.stand || !['READY','INBOUND','ENTRY','TAXI','STOPPED'].includes(f.phase))return 'Aircraft is not ready to taxi';
  const dep=ac.kind==='dep';
  const boundary=dep?'APR':'GRD';
  const split=(f.linked||f.owner==='APR')&&apronEntries.size>0;
  const first=split && f.owner===boundary;
  if(first && f.phase==='ENTRY')return 'Transfer at the apron boundary first';
  let text=input.toUpperCase().replace(/[,·]/g,' ').replace(/\s+/g,' ').trim()
    .replace(/\bRWY\b/g,'RUNWAY').replace(/\bHOLDING POINT\b/g,'POINT').replace(/\bAPRON ENTRY\b/g,'ENTRY')
    .replace(/^ENTRY /,'TAXI TO ENTRY ').replace(/^HOLD /,'TAXI HOLD ').replace(/^TAXI /,'');
  const hold=text.match(/(?:^| )(?:AND )?HOLD (SHORT(?: OF)? |AT )?(.+)$/);
  let stop=hold?.[2].replace(/^(?:POINT|TAXIWAY) /,'');
  const short=hold?.[1]?.startsWith('SHORT');
  if(hold)text=text.slice(0,-hold[0].length).trim();
  const viaFirst=text.match(/^VIA (.+?) TO (.+)$/);
  if(viaFirst)text='TO '+viaFirst[2]+' VIA '+viaFirst[1];
  const parts=text.split(/(?:^| )VIA /);
  if(parts.length>2||parts[1]===''||/\bVIA$/.test(text))return 'Specify taxiways after VIA';
  let dest=parts[0].replace(/^TO /,'');
  let routeText=parts[1]??'';
  if(!parts[1] && !text.startsWith('TO ') && !/^(?:POINT|RUNWAY|ENTRY|STAND) /.test(dest) && dest){
    routeText=dest;dest='';
  }
  const via:string[]=[];
  const tokens=routeText.split(' ').filter(Boolean);
  for(let i=0;i<tokens.length;i++){
    const token=tokens[i];
    // Some taxiways have two-word names, such as "Center 2".
    if(tokens[i+1] && names.has(token+' '+tokens[i+1])){via.push(token+' '+tokens[i+1]);i++;}
    else if(['BLUE','ORANGE','WEST'].includes(token)&&via.length)via[via.length-1]+=' '+token;
    else if(names.has(token))via.push(token);
    else return 'Unknown taxiway '+token;
  }
  if(via.length>graph.length)return 'Route too long';
  const runway=stop?.match(/^(?:RUNWAY )?(\d{2}[LR]?)$/);
  if(runway){
    if(!dep || runway[1]!==r.id)return 'Check runway '+r.id;
    if(!dest)dest='RUNWAY '+r.id;
    stop=undefined;
  }
  const early=split&&!first && !!f.remaining && f.phase==='TAXI';
  const prefix=early?[...f.route]:ids.has(ac.pos)?[]:f.route.slice(0,1);
  const origin=prefix.at(-1)??ac.pos;
  const start=ids.get(origin);
  if(start===undefined)return 'No mapped taxiway ahead';
  const cross=first || apronEntries.size>0 && !split && (f.phase==='READY'||f.phase==='INBOUND'||!!f.remaining || f.route.some(p=>apronEntries.has(p)));
  // "Taxi to entry" without a name lets the route choose among the permitted apron entries.
  const anyEntry=dest==='ENTRY';
  const explicitEntry=anyEntry || dest.startsWith('ENTRY ') || entryNames.has(dest);
  const gate=anyEntry?undefined:explicitEntry?dest.replace(/^ENTRY /,''):via.find(v=>entryNames.has(v));
  if(gate && (!cross||!entryNames.has(gate)))return 'Invalid apron entry '+gate;
  let intersection=f.intersection;
  const bar=dest.match(/^(?:POINT )?([AB]\d+|[A-F])(?: RUNWAY (\d{2}[LR]?))?$/);
  if(explicitEntry) {
    if(stop===gate&&!short)stop=undefined;
  }else if(dest.startsWith('STAND ') || /^\d{3}[A-Z]?$/.test(dest)){
    if(dep||dest.replace(/^STAND /,'')!==f.stand)return 'Check assigned stand '+f.stand;
  }else if(dep && bar && runwayAccess(r,bar[1])){
    if(bar[2] && bar[2]!==r.id)return 'Check runway '+r.id;
    intersection=bar[1];
  }else if(dest==='POINT'||/^(?:POINT )?(?:RUNWAY )?\d{2}[LR]?$/.test(dest)){
    if(!dep || dest!=='POINT'&&!dest.endsWith(r.id))return 'Check runway '+r.id;
  }else if(dest){
    if(stop || /^POINT [AB]\d+$/.test(dest))return 'Invalid holding point '+dest;
    stop=dest.replace(/^POINT /,'');
  }
  if(dep && !bar && via.length && runwayAccess(r,via.at(-1)!))intersection=via.at(-1)!;
  if(stop && !names.has(stop) && !(/^HP\d+$/.test(stop)&&intermediate.has(Number(stop.slice(2)))))return 'Unknown holding point '+stop;
  if(stop && short && via.at(-1)===stop)via.pop();
  if(!stop && !via.length && !dest)return 'Specify a taxi route or clearance limit';
  const access=runwayAccess(r,intersection);
  const lead=surface.parking.find(p=>p.name===f.stand)!.path;
  const goal=ids.get(dep?access!.hold:lead[0])!;
  const steps=search(start,goal,via,stop,gate,cross,ac,r,new Set(prefix.slice(0,-1)));
  if(!steps)return 'No connected route for this aircraft, entry and runway';
  const gateIndex=steps.findIndex(s=>entries.has(s.node));
  const entry=entries.get(steps[gateIndex]?.node)??f.entry;
  const splitIndex=first||explicitEntry?gateIndex+1:steps.length;
  if((first||explicitEntry)&&!splitIndex)return 'No apron crossing on route';
  const thru=steps.slice(0,splitIndex);
  const tail=steps.slice(splitIndex);
  const route=thru.map(s=>points[s.node]);
  const after=tail.map(s=>points[s.node]);
  if(!dep)(after.length?after:route).push(...lead.slice(1));
  const plan:TaxiPlan={route,via:labels(thru),entry,intersection,
    destination:after.length?'ENTRY '+entry:dep?'HOLDING POINT '+intersection+' RUNWAY '+r.id:'STAND '+f.stand,
    end:route.at(-1)!};
  if(after.length){
    plan.after=after;
    plan.afterVia=labels(tail);
  }
  if(stop){
    const index=thru.findIndex(s=>s.leg>via.length);
    if(index<0)return 'Holding point is beyond the apron boundary';
    const count=short?stopBefore(origin,route,index):index+1;
    if(!count)return 'Too close to hold short of '+stop;
    if(count<route.length){
      plan.resume=route.splice(count);
      plan.hold=(short?'SHORT OF ':'')+stop;
      plan.via=labels(thru.slice(0,index+1));
    }
  }
  route.unshift(...prefix);
  if(!route.length)return 'Already at clearance limit';
  plan.end=route.at(-1)!;
  return plan;
}
