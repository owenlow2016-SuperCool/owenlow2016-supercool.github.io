import{createBills}from'./bills.js?v=12240458';
const u=f=>new URL(f,import.meta.url).href;
export default async(back,front)=>{
  const textures={front:u('bill-front.webp'),back:u('bill-back.webp'),normal:u('bill-normal.webp')},p=!!window.__hold;
  const a=await createBills({canvas:back,textures,seed:7,count:30,loop:0,keepOut:null,glow:.4,preserveDrawingBuffer:p});
  const b=await createBills({canvas:front,textures,seed:31,count:8,loop:0,keepOut:(W,H)=>({x:W*.045,y:0,w:W*.88,h:H}),glow:.2,preserveDrawingBuffer:p});
  return[a,{resize:(w,h,d)=>b.resize(w,h,Math.min(d,1.25)),draw:b.draw,burst:b.burst}]};
