'use client';
import {useEffect,useState,type ReactNode} from 'react';
import {useLocale} from './locale';

export type ActivityEvent={id:string;record_id:string;event:string;detail:string;actor:string;at:string};
type Page={events:ActivityEvent[];next:string|null;head?:string|null};
async function readPage(revision:string,record?:string,before?:string,signal?:AbortSignal):Promise<Page>{
 const params=new URLSearchParams({view:'history'});
 if(record)params.set('record',record);
 if(before)params.set('before',before);
 const response=await fetch('/api/workspace?'+params,{
  cache:'no-store',headers:{'X-Workspace-Revision':revision},signal
 });
 if(response.status===401)window.dispatchEvent(new Event('hub-session-expired'));
 const data=await response.json() as Page & {error?:string};
 if(!response.ok||!Array.isArray(data.events)||(before&&data.next===before))
  throw new Error(data.error||'Could not load activity.');
 return data;
}

// Only explicit searches and exports need every page. Never export a partial list.
export async function fullHistory(revision:string,first?:Page,signal?:AbortSignal){
 let page=first??await readPage(revision,undefined,undefined,signal);
 const events=[...page.events];
 while(page.next){
  page=await readPage(revision,undefined,page.next,signal);
  events.push(...page.events);
 }
 return events;
}

// The parent keys this component by record and revision. A different snapshot
// must never inherit a cursor or clear boundary from the previous one.
export function ActivityPages({revision,record,first,searching=false,refresh,children}:{
 revision:string;record?:string;first?:Page;searching?:boolean;refresh:()=>void;
 children:(events:ActivityEvent[],head?:string|null)=>ReactNode;
}){
 const {t}=useLocale();
 const [page,setPage]=useState(first);
 const [error,setError]=useState('');
 const [busy,setBusy]=useState(false);
 const [attempt,setAttempt]=useState(0);
 useEffect(()=>{
  if(page&&(!searching||!page.next))return;
  const controller=new AbortController();
  const {signal}=controller;
  const task=page?fullHistory(revision,page,signal).then(events=>({events,next:null})):
   readPage(revision,record,undefined,signal);
  task.then(result=>{if(!signal.aborted)setPage(result);})
   .catch(e=>{if(!signal.aborted)setError(e.message);});
  return ()=>controller.abort();
 },[revision,record,searching,page,attempt]);
 async function more(){
  if(!page?.next||busy)return;
  setBusy(true);
  try{
   const next=await readPage(revision,record,page.next);
   setPage({...page,events:[...page.events,...next.events],next:next.next});
  }catch(e){setError(e instanceof Error?e.message:'Could not load activity.');}
  finally{setBusy(false);}
 }
 return <>
  {page&&children(page.events,page.head)}
  {error?<div role="alert">{t(error)} <button type="button" onClick={()=>{
   setError('');setAttempt(n=>n+1);refresh();
  }}>{t('Try again')}</button></div>:
   (!page||busy||(searching&&page.next))?<p role="status">{t('Loading…')}</p>:
   page.next&&<button type="button" onClick={more}>{t('See more')}</button>}
 </>;
}
