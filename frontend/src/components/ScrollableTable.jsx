import { useEffect,useRef,useState } from 'react';
// Touch scrolling is native. Mouse dragging also works in desktop device emulation.
export default function ScrollableTable({children,className=''}){
  const ref=useRef(null),drag=useRef(null),suppress=useRef(false);
  const [position,setPosition]=useState({overflow:false,left:false,right:false});
  useEffect(()=>{
    const el=ref.current;
    const update=()=>{const max=el.scrollWidth-el.clientWidth;const next={overflow:max>2,left:el.scrollLeft>2,right:el.scrollLeft<max-2};setPosition(p=>p.overflow===next.overflow&&p.left===next.left&&p.right===next.right?p:next);};
    const observer=new ResizeObserver(update);observer.observe(el);if(el.firstElementChild)observer.observe(el.firstElementChild);
    const mutation=new MutationObserver(update);mutation.observe(el,{childList:true,subtree:true,characterData:true});
    el.addEventListener('scroll',update,{passive:true});update();return()=>{observer.disconnect();mutation.disconnect();el.removeEventListener('scroll',update);};
  },[]);
  function down(e){suppress.current=false;if(e.pointerType!=='mouse'||e.button!==0||e.target.closest('button,a,input,select,textarea,label,[role="button"]')||!position.overflow)return;drag.current={id:e.pointerId,x:e.clientX,y:e.clientY,start:ref.current.scrollLeft,active:false};}
  function move(e){const d=drag.current;if(!d||d.id!==e.pointerId)return;if(!e.buttons){end();return;}const dx=e.clientX-d.x;if(!d.active){if(Math.abs(dx)<7||Math.abs(dx)<Math.abs(e.clientY-d.y))return;d.active=true;suppress.current=true;ref.current.setPointerCapture(e.pointerId);ref.current.classList.add('pf-table-dragging');}e.preventDefault();ref.current.scrollLeft=d.start-dx;}
  function end(){const d=drag.current;drag.current=null;const el=ref.current;if(d&&el?.hasPointerCapture(d.id))el.releasePointerCapture(d.id);el?.classList.remove('pf-table-dragging');}
  function click(e){if(suppress.current){e.preventDefault();e.stopPropagation();suppress.current=false;}}
  function scroll(direction){const el=ref.current;el.scrollBy({left:direction*Math.max(160,el.clientWidth*.7),behavior:window.matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});}
  return <div className={`pf-table-region ${className}`}><div className="table-wrap pf-scroll-table" ref={ref} tabIndex={position.overflow?0:undefined} role="region" aria-label="Scrollable data table" onPointerDown={down} onPointerMove={move} onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end} onClickCapture={click}>{children}</div>{position.overflow&&<div className="pf-table-controls"><span>Swipe or drag to see more columns</span><div><button type="button" className="secondary" aria-label="Scroll table left" disabled={!position.left} onClick={()=>scroll(-1)}>←</button><button type="button" className="secondary" aria-label="Scroll table right" disabled={!position.right} onClick={()=>scroll(1)}>→</button></div></div>}</div>;
}
