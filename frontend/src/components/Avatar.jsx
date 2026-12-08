import { useState } from 'react';
export default function Avatar({user,large=false}){
  const [failed,setFailed]=useState('');
  const name=user?.name||'User';
  const initials=name.trim().split(/\s+/).slice(0,2).map(s=>Array.from(s)[0]?.toUpperCase()).join('');
  const photo=user?.avatar;
  return <span className={`pf-avatar pf-photo-avatar ${large?'pf-avatar-large':''}`} aria-hidden="true">{photo&&photo!==failed?<img src={photo} alt="" onError={()=>setFailed(photo)}/>:initials||'U'}</span>;
}
