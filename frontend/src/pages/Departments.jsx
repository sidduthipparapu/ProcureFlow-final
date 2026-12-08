import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth.js';
import { useWorkspaceData } from '../hooks/useWorkspaceData.js';
import { createDepartment } from '../services/workspaceService.js';
export default function Departments() {
  const {session}=useAuth(); const admin=session.user.role==='admin';
  const {data,loading,error,reload}=useWorkspaceData('/departments');
  const [name,setName]=useState(''); const [message,setMessage]=useState(''); const [failure,setFailure]=useState(''); const [busy,setBusy]=useState(false); const [search,setSearch]=useState('');
  async function submit(e){e.preventDefault();setBusy(true);setFailure('');setMessage('');try{await createDepartment({name});setName('');setMessage('Department created');await reload();}catch(e){setFailure(e.message);}finally{setBusy(false);}}
  return <section className="content page-enter"><span className="eyebrow">ORGANIZATION / STRUCTURE</span><h1>Departments</h1><p>Organize your teams and control departmental budgets.</p>
    {admin && <form className="panel inline-form" onSubmit={submit}><label>Department name<input required maxLength={100} value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. Information Technology"/></label><button disabled={busy}>{busy?'Creating…':'Add department'}</button></form>}
    {(error||failure)&&<p className="error" role="alert">{failure||error}</p>}{message&&<p className="success" role="status">{message}</p>}
    <div className="toolbar"><h2>{data.length} departments</h2><input aria-label="Search departments" placeholder="Search departments" value={search} onChange={e=>setSearch(e.target.value)}/></div>
    {loading?<p>Loading departments…</p>:<div className="department-grid">{data.filter(d=>d.name.toLowerCase().includes(search.toLowerCase())).map(d=><article className="panel department-card" key={d._id}><span className="department-icon">{d.name.slice(0,2).toUpperCase()}</span><h2>{d.name}</h2>{admin&&<Link to={`/modules/budgets?department=${d._id}`}>Manage budget →</Link>}</article>)}</div>}
    {!loading&&!data.length&&<p className="empty">No departments yet. {admin?'Create your first department above.':''}</p>}
  </section>;
}
