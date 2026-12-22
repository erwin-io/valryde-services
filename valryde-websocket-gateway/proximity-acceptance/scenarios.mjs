// Deterministic synthetic trajectories; not a production source of location data.
import {readFileSync} from 'node:fs';
const geo=JSON.parse(readFileSync(new URL('./fixtures/cebu-01k-parkmall-urgello.geojson',import.meta.url)));
const route=(geo.type==='Feature'?geo.geometry:geo).coordinates;
const rad=x=>x*Math.PI/180, deg=x=>x*180/Math.PI;
const R=6371008.8;
export const distance=(a,b)=>{
 const dlat=rad(b.latitude-a.latitude),dlon=rad(b.longitude-a.longitude);
 const h=Math.sin(dlat/2)**2+Math.cos(rad(a.latitude))*Math.cos(rad(b.latitude))*Math.sin(dlon/2)**2;
 return 2*R*Math.asin(Math.sqrt(Math.min(1,h)));
};
export function destination(p,meters,bearing=0){
 const d=meters/R,t=rad(bearing),lat=rad(p.latitude),lon=rad(p.longitude);
 const l=Math.asin(Math.sin(lat)*Math.cos(d)+Math.cos(lat)*Math.sin(d)*Math.cos(t));
 return {latitude:deg(l),longitude:deg(lon+Math.atan2(Math.sin(t)*Math.sin(d)*Math.cos(lat),Math.cos(d)-Math.sin(lat)*Math.sin(l)))};
}
export const origin={latitude:route[0][1],longitude:route[0][0]};
const onRoad=route.map(([longitude,latitude])=>({latitude,longitude}));
const length=[0];
for(let i=1;i<onRoad.length;i++)length.push(length.at(-1)+distance(onRoad[i-1],onRoad[i]));
export const roadLength=length.at(-1);
export function roadAt(m){
 const t=Math.min(roadLength,Math.max(0,m));
 const i=Math.max(1,length.findIndex(d=>d>=t)),a=onRoad[i-1],b=onRoad[i];
 const f=(t-length[i-1])/Math.max(0.001,length[i]-length[i-1]);
 return {latitude:a.latitude+(b.latitude-a.latitude)*f,longitude:a.longitude+(b.longitude-a.longitude)*f};
}
export const fixtureEpoch=Date.UTC(2026,0,1);
const step=(seconds,center,vehicles,expect,network={})=>({seconds,center,vehicles,expect,network});
const vehicle=(id,position,extra={})=>({id,...position,route:'01K-outbound',online:true,onRoute:true,speed:20,heading:0, ...extra});
const v=(meters,extra={})=>vehicle('jeep-A',destination(origin,meters,195),extra);
const live=(...ids)=>({live:ids,estimated:[],hidden:[]});
const estimated=(...ids)=>({live:[],estimated:ids,hidden:[]});
const hidden=(...ids)=>({live:[],estimated:[],hidden:ids});
const simple=(id,steps)=>({id,steps});
export const scenarios=[
 simple('01-stationary-nearby',[step(0,origin,[v(10,{speed:0})],live('jeep-A')),step(10,origin,[v(10,{speed:0})],live('jeep-A'))]),
 simple('02-new-enter-2500m',[step(0,origin,[v(2501)],estimated('jeep-A')),step(10,origin,[v(2499)],live('jeep-A'))]),
 simple('03-exit-3000m',[step(0,origin,[v(2490)],live('jeep-A')),step(10,origin,[v(2999)],live('jeep-A')),step(20,origin,[v(3001)],estimated('jeep-A')),step(30,origin,[v(2750)],estimated('jeep-A'))]),
 simple('04-far-tier-5000m',[step(0,origin,[v(4999)],estimated('jeep-A')),step(10,origin,[v(5001)],hidden('jeep-A'))]),
 simple('05-rider-walks',[step(0,destination(origin,2520,15),[v(0)],estimated('jeep-A')),step(10,destination(origin,2490,15),[v(0)],live('jeep-A'))]),
 simple('06-rider-on-board',[step(0,roadAt(150),[vehicle('jeep-A',roadAt(150))],live('jeep-A')),step(10,roadAt(220),[vehicle('jeep-A',roadAt(220))],live('jeep-A'))]),
 simple('07-approach-pass-recede',[step(0,roadAt(1200),[vehicle('jeep-A',roadAt(100))],live('jeep-A')),step(60,roadAt(1200),[vehicle('jeep-A',roadAt(1200))],live('jeep-A')),step(120,roadAt(1200),[vehicle('jeep-A',roadAt(2000))],live('jeep-A'))]),
 simple('08-congested-stop-start',[step(0,roadAt(800),[vehicle('jeep-A',roadAt(850),{speed:0})],live('jeep-A')),step(10,roadAt(800),[vehicle('jeep-A',roadAt(850),{speed:0})],live('jeep-A')),step(20,roadAt(800),[vehicle('jeep-A',roadAt(865),{speed:5})],live('jeep-A'))]),
 simple('09-turn-speed-heading',[step(0,roadAt(1400),[vehicle('jeep-A',roadAt(1400),{heading:180,speed:18})],live('jeep-A')),step(10,roadAt(1400),[vehicle('jeep-A',roadAt(1450),{heading:230,speed:10})],live('jeep-A'))]),
 simple('10-parallel-road-wrong-route',[step(0,roadAt(1000),[vehicle('jeep-A',destination(roadAt(1000),25),{route:'other'})],hidden('jeep-A'))]),
 simple('11-intersecting-opposite-direction',[step(0,roadAt(1200),[vehicle('jeep-A',roadAt(1200),{route:'01K-inbound'})],hidden('jeep-A'))]),
 simple('12-off-route',[step(0,origin,[v(500)],live('jeep-A')),step(10,origin,[v(500,{onRoute:false})],hidden('jeep-A'))]),
 simple('13-offline',[step(0,origin,[v(200)],live('jeep-A')),step(10,origin,[v(200,{online:false})],hidden('jeep-A'))]),
 simple('14-missing-stale-fix',[step(0,origin,[v(500)],live('jeep-A')),step(31,origin,[],hidden('jeep-A'))]),
 simple('15-jitter-hysteresis',[step(0,origin,[v(2490)],live('jeep-A')),step(10,origin,[v(2510)],live('jeep-A')),step(20,origin,[v(2485)],live('jeep-A'))]),
 simple('16-out-of-order-fix',[step(0,origin,[v(500)],live('jeep-A')),step(10,origin,[v(400)],live('jeep-A')),step(20,origin,[v(6000,{fixOffsetSeconds:-19})],live('jeep-A'))]),
 simple('17-invalid-coordinates',[step(0,origin,[v(500)],live('jeep-A')),step(10,origin,[v(500,{latitude:95})],live('jeep-A'))]),
 simple('18-latency-duplicate',[step(0,origin,[v(400)],live('jeep-A')),step(10,origin,[v(650)],live('jeep-A'),{latencyMs:250,duplicates:2})]),
 simple('19-disconnection-reconnect',[step(0,origin,[v(400)],live('jeep-A')),step(10,origin,[v(3200)],estimated('jeep-A'),{disconnect:true,reconnect:true})]),
 simple('20-dropping-client-message',[step(0,origin,[v(400)],live('jeep-A')),step(10,origin,[v(6000)],hidden('jeep-A'),{dropFirstFrame:true,reconnect:true})]),
 simple('21-mixed-density-fleet',[step(0,origin,Array.from({length:50},(_,i)=>vehicle('jeep-'+i,destination(origin,i<25?1500+i:4000+i,i*9))),{live:Array.from({length:25},(_,i)=>'jeep-'+i),estimated:Array.from({length:25},(_,i)=>'jeep-'+(25+i)),hidden:[]})]),
 simple('23-1000-vehicle-snapshot',[step(0,origin,Array.from({length:1000},(_,i)=>vehicle('jeep-'+i,destination(origin,i<100?1000+i:i<400?3500+i:6000+i,i*17))),{live:Array.from({length:100},(_,i)=>'jeep-'+i),estimated:Array.from({length:300},(_,i)=>'jeep-'+(100+i)),hidden:Array.from({length:600},(_,i)=>'jeep-'+(400+i))})]),
 simple('22-combined-failure',[step(0,origin,[v(2400)],live('jeep-A')),step(10,destination(origin,30),[v(3350)],estimated('jeep-A'),{latencyMs:400,duplicates:2,disconnect:true,reconnect:true})]),
];
