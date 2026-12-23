// 主视觉：Blender 渲染的底图 + 法线打光 + 蜡烛脉冲 + 飞钞
const VS=`#version 300 es
in vec2 p;out vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
const FS=`#version 300 es
precision highp float;in vec2 v;out vec4 o;
uniform sampler2D uP,uN,uM,uG;uniform float t,cut,fade,asp,boost;uniform vec4 crop;
float h1(float n){return fract(sin(n*127.1)*43758.5453);}
float h2(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
const float FZ=-1.50;
float band(vec2 P,vec3 n,float c,float s){           // 一条竖光从左扫到右，用反射算
  vec3 V=normalize(vec3(P.x,30.,P.y));vec3 R=reflect(V,n);float k=30./max(-R.y,.12);
  float u=(P.x+R.x*k)*.94+(P.y+R.z*k)*.34;float d=(u-c)/s;return exp(-d*d);}
void main(){
  vec2 uv=crop.xy+v*crop.zw;vec3 base=texture(uP,uv).rgb;vec3 m=texture(uM,uv).rgb;vec4 g=texture(uG,uv);
  vec2 P=vec2((uv.x-.5)*14.4,(uv.y-.5)*4.8);
  float T=6.2,ph=fract(t/T);float e=smoothstep(0.,.62,ph);float c=mix(-36.,40.,e);
  // 扫光
  vec3 n=normalize(texture(uN,uv).rgb*2.-1.);float a=band(P,n,c,2.6),b=band(P,n,c-5.5,1.1);
  vec3 gold=vec3(1.,.80,.42),wh=vec3(1.,.985,.94);
  vec3 add=(gold*a*.85+vec3(1.,.96,.84)*b*.95)*m.r+wh*(a*.26+b*.16)*m.g;
  // 倒影也有
  float zr=2.*FZ-P.y;if(P.y<FZ){vec2 ur=vec2(uv.x,zr/4.8+.5);vec3 mr=texture(uM,ur).rgb;vec3 nr=normalize(texture(uN,ur).rgb*2.-1.);float q=.42*exp((P.y-FZ)*.9);add+=(gold*band(vec2(P.x,zr),nr,c,2.6)*.6*mr.r+wh*band(vec2(P.x,zr),nr,c,2.6)*.2*mr.g)*q;}
  // 蜡烛：各自跳动，再有一道光从左跑到右
  float id=floor((P.x+7.4)/.9);float tick=.10*sin(t*2.1+id*2.4)+.07*sin(t*5.3+id*4.1)+.05*(h1(id+floor(t*3.))-.5);
  float run=exp(-pow((P.x-mix(-9.,9.5,smoothstep(.02,.60,ph)))/1.1,2.));float hero=smoothstep(5.4,6.2,P.x)*exp(-pow((ph-.60)/.11,2.));
  float amp=tick+run*.55+hero*1.15+boost*.9*smoothstep(4.,6.6,P.x);
  vec3 col=mix(vec3(.05,1.,.50),vec3(1.,.48,.10),g.a);
  add+=col*(g.r*amp*.95+g.g*max(amp,0.)*.55);
  base*=1.-.10*m.r-.04*m.g;float ex=max(max(-uv.y,uv.y-1.),0.);add*=exp(-ex*9.);base=mix(vec3(.018,.040,.030),base,exp(-ex*2.6));vec3 x=base+add*(1.-base*.42);x*=1.+tick*.10*m.b;
  x+=(h2(gl_FragCoord.xy+fract(t)*61.)-.5)*.022;
  for(int i=0;i<5;i++){vec2 S=i==0?vec2(-.42,.36):i==1?vec2(1.42,.40):i==2?vec2(3.62,.38):i==3?vec2(5.72,.42):vec2(6.05,-1.22);float ts=.22+.045*float(i)+.02;float f=exp(-pow((ph-ts)/.020,2.));vec2 d=abs(P-S);float r=length(d);float st=exp(-d.x*7.)*exp(-d.y*55.)+exp(-d.y*7.)*exp(-d.x*55.)+.55*exp(-r*r*90.);x+=vec3(1.,.93,.74)*st*f*1.3;}
  float tx=clamp(max(m.r,m.g)*1.02,0.,1.);if(cut>.5){float hd=g.b*.72;o=vec4(clamp(x,0.,1.)*tx,tx+(1.-tx)*hd)*fade;}else o=vec4(clamp(x,0.,1.)*fade,1.);}`;
const DV=`#version 300 es
in vec4 a;in vec4 b;uniform float t;uniform vec2 res;uniform float dpr;out float q;out float w;
void main(){float L=a.w;float k=fract(t/L+b.x);float x=a.x+sin(t*b.y+b.x*40.)*.025+k*b.z;float y=mix(-1.1,1.15,k)*1.+a.y*.0;y=fract((a.y+k*1.0))*2.3-1.15;
gl_Position=vec4(fract(x*.5+.5)*2.-1.,y,0.,1.);w=b.w;gl_PointSize=a.z*dpr*res.y/300.;q=(.35+.65*pow(.5+.5*sin(t*(2.+b.y)+b.x*50.),3.))*smoothstep(0.,.12,k)*smoothstep(1.,.85,k);}`;
const DF=`#version 300 es
precision highp float;in float q;in float w;out vec4 o;uniform float fade;void main(){float d=length(gl_PointCoord-.5)*2.;float s=smoothstep(1.,w,d);vec3 c=vec3(1.,.74,.32);o=vec4(c*s*q*.75*fade,0.);}`;
function prog(g,v,f){const p=g.createProgram();for(const[t,s]of[[g.VERTEX_SHADER,v],[g.FRAGMENT_SHADER,f]]){const h=g.createShader(t);g.shaderSource(h,s);g.compileShader(h);if(!g.getShaderParameter(h,g.COMPILE_STATUS))throw new Error(g.getShaderInfoLog(h));g.attachShader(p,h)}g.linkProgram(p);if(!g.getProgramParameter(p,g.LINK_STATUS))throw new Error(g.getProgramInfoLog(p));return p}
const load=u=>new Promise((r,j)=>{const i=new Image;i.decoding='async';i.onload=()=>r(i);i.onerror=()=>j(new Error('img '+u));i.src=u});
function layer(cv,img,cut){
  const g=cv.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,preserveDrawingBuffer:true,powerPreference:'high-performance'});if(!g)return null;
  const p=prog(g,VS,FS),q=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,q);g.bufferData(g.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),g.STATIC_DRAW);
  const va=g.createVertexArray();g.bindVertexArray(va);const l=g.getAttribLocation(p,'p');g.enableVertexAttribArray(l);g.vertexAttribPointer(l,2,g.FLOAT,false,0,0);
  img.forEach((im,i)=>{const x=g.createTexture();g.activeTexture(g.TEXTURE0+i);g.bindTexture(g.TEXTURE_2D,x);g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL,true);g.pixelStorei(g.UNPACK_PREMULTIPLY_ALPHA_WEBGL,false);g.pixelStorei(g.UNPACK_COLORSPACE_CONVERSION_WEBGL,g.NONE);g.texImage2D(g.TEXTURE_2D,0,g.RGBA,g.RGBA,g.UNSIGNED_BYTE,im);if(!i)g.generateMipmap(g.TEXTURE_2D);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_MIN_FILTER,i?g.LINEAR:g.LINEAR_MIPMAP_LINEAR);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_S,g.CLAMP_TO_EDGE);g.texParameteri(g.TEXTURE_2D,g.TEXTURE_WRAP_T,g.CLAMP_TO_EDGE)});
  g.useProgram(p);const U=n=>g.getUniformLocation(p,n);['uP','uN','uM','uG'].forEach((n,i)=>g.uniform1i(U(n),i));const u={};['t','cut','fade','asp','crop','boost'].forEach(n=>u[n]=U(n));
  let dp,dv,du;if(!cut){dp=prog(g,DV,DF);const N=70,A=new Float32Array(N*8);let s=7;const r=()=>(s=(s*16807)%2147483647)/2147483647;for(let i=0;i<N;i++){const f=r()<.12;A.set([r()*2-1,r(),f?9+r()*16:1.6+r()*3.2,9+r()*12,r(),.3+r()*.9,(r()-.3)*.35,f?.55:.05],i*8)}dv=g.createVertexArray();g.bindVertexArray(dv);const b=g.createBuffer();g.bindBuffer(g.ARRAY_BUFFER,b);g.bufferData(g.ARRAY_BUFFER,A,g.STATIC_DRAW);['a','b'].forEach((n,i)=>{const k=g.getAttribLocation(dp,n);g.enableVertexAttribArray(k);g.vertexAttribPointer(k,4,g.FLOAT,false,32,i*16)});du={};['t','res','dpr','fade'].forEach(n=>du[n]=g.getUniformLocation(dp,n));du.N=N}
  return{g,draw(t,fade,crop,boost,dpr){g.viewport(0,0,cv.width,cv.height);g.disable(g.BLEND);g.clearColor(0,0,0,0);g.clear(g.COLOR_BUFFER_BIT);g.useProgram(p);g.bindVertexArray(va);g.uniform1f(u.t,t);g.uniform1f(u.cut,cut?1:0);g.uniform1f(u.fade,fade);g.uniform1f(u.boost,boost);g.uniform4fv(u.crop,crop);g.drawArrays(g.TRIANGLES,0,3);
    if(dp){g.enable(g.BLEND);g.blendFunc(g.ONE,g.ONE);g.useProgram(dp);g.bindVertexArray(dv);g.uniform1f(du.t,t);g.uniform2f(du.res,cv.width/dpr,cv.height/dpr);g.uniform1f(du.dpr,dpr);g.uniform1f(du.fade,fade);g.drawArrays(g.POINTS,0,du.N)}}}}
export async function mountHero(el,{base='./assets/',bills=null}={}){
  el.innerHTML='';el.style.position='relative';el.style.overflow='hidden';el.style.background=`#050B08 url(${base}plate.webp) center/cover`;
  const mk=z=>{const c=document.createElement('canvas');Object.assign(c.style,{position:'absolute',inset:0,width:'100%',height:'100%',zIndex:z,display:'block'});el.appendChild(c);return c};
  const c0=mk(1),c1=mk(2),c2=mk(3),c3=mk(4);const img=await Promise.all(['plate.webp','normal.webp','mask.webp','glow.webp'].map(f=>load(base+f)));
  const L0=layer(c0,img,false),L2=layer(c2,img,true);let B1=null,B3=null;
  if(bills){try{[B1,B3]=await bills(c1,c3)}catch(e){console.warn('bills',e)}}
  let W=0,H=0,D=1,crop=new Float32Array([0,0,1,1]),boost=0;
  const fit=()=>{const r=el.getBoundingClientRect();W=Math.max(1,r.width);H=Math.max(1,r.height);D=Math.min(2,devicePixelRatio||1);for(const c of[c0,c2]){c.width=Math.round(W*D);c.height=Math.round(H*D)}
    const a=W/H,A=img[0].naturalWidth/img[0].naturalHeight,h=A/a;crop.set([0,h<=1?(1-h)*.30:(1-h)*(h<1.5?.55:.42),1,h]);B1&&B1.resize(W,H,D);B3&&B3.resize(W,H,D)};fit();
  const api={fit,draw(t){boost*=.93;const f=Math.min(1,.0+t/.9);L0&&L0.draw(t,f,crop,boost,D);B1&&B1.draw(t);L2&&L2.draw(t,f,crop,boost,D);B3&&B3.draw(t)},burst(x,y,n=34){boost=1;B1&&B1.burst&&B1.burst(x,y,n);B3&&B3.burst&&B3.burst(x,y,Math.round(n*.18))},canvases:[c0,c1,c2,c3]};
  return api}
