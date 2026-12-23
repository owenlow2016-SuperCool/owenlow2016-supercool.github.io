// 飞钞：真 3D 纸钞（原生 WebGL2，无依赖）。用法见档案最下面的 createBills。
// 做法：每张钞票先画进图集里自己的一格（真透视、真弯曲、4x MSAA），再按那一张的景深和速度做模糊，
//       最后由远到近叠起来。所以前景糊的边缘是真的半透明，不会跟后面的钞票互相渗。
// 一次 draw 共 5 个 pass：画钞票 → 模糊 x2（只跑糊的那几格）→ 叠图（线性光）→ 输出。
const TAU = Math.PI * 2, CAM = 30, UNITS = 14.4, BW = 2, BH = BW * 436 / 1024, ROW = 14, MAXB = 256;
const mix = (a, b, t) => a + (b - a) * t, clamp = (x, a, b) => x < a ? a : x > b ? b : x, pmod = (a, b) => ((a % b) + b) % b;
const rand = s => () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const hash = (a, b, c) => Math.imul(Math.imul(a + 101, 73856093) ^ Math.imul(b + 57, 19349663) ^ Math.imul(c + 13, 83492791), 2654435761) | 0;

// ---------- 着色器 ----------
const HEAD = `#version 300 es
precision highp float;precision highp int;precision highp sampler2D;
uniform sampler2D uD;
const float BW=${BW.toFixed(1)},BH=${BH.toFixed(6)};
`;
const VS_BILL = HEAD + `
layout(location=0) in vec4 a;layout(location=1) in float side;
uniform vec4 uV;uniform vec2 uA;
out vec2 vUV;out vec3 vP,vN,vT;out float vK,vE;flat out int vI;
vec4 F(int k){return texelFetch(uD,ivec2(k,gl_InstanceID),0);}
vec4 B4,B5,B6;float fold;
// 沿 d 方向弯：曲率一路积分，长度不变，所以像纸不像橡皮
vec3 arc(vec3 p,vec2 d,float k,float am,float q,float ph){
  vec2 e=vec2(-d.y,d.x);float s=dot(p.xy,d),t=dot(p.xy,e),h=s/7.,b=am*sin(ph),X=0.,Z=0.,th;
  for(int i=0;i<7;i++){float u=(float(i)+.5)*h;th=k*u+am*sin(q*u+ph)-b;X+=cos(th);Z+=sin(th);}
  th=k*s+am*sin(q*s+ph)-b;
  return vec3(d*(X*h-p.z*sin(th))+e*t,Z*h+p.z*cos(th));}
vec3 shape(vec3 p){
  vec2 cr=B6.xy*vec2(BW,BH)*.5,dc=normalize(vec2(B6.x*.8,B6.y));float s=dot(p.xy-cr,dc)+B6.z;   // 折角
  if(s>0.){float th=B6.w*s,k=B6.w;p.xy+=dc*(sin(th)/k-s-p.z*sin(th));p.z=(1.-cos(th))/k+p.z*cos(th);}
  float r=sqrt(p.x*p.x+.0009),c=cos(fold*.5),n=sin(fold*.5);                                     // 中线对折过的痕
  p=vec3(p.x*c-p.z*n*p.x/r,p.y,(r-.03)*n+p.z*c);
  p=arc(p,vec2(-B4.y,B4.x),B5.z,0.,1.,0.);
  return arc(p,B4.xy,B4.z,B4.w,B5.x,B5.y);}
void main(){
  vec4 c=F(0),X=F(1),Y=F(2),Z=F(3),T=F(7),O=F(8);B4=F(4);B5=F(5);B6=F(6);fold=Y.w;vI=gl_InstanceID;
  mat3 R=mat3(X.xyz,Y.xyz,Z.xyz);vec2 f=vec2(a.x-.5,.5-a.y)*vec2(BW,BH);
  vec3 p=shape(vec3(f,side*.0042)),p0=shape(vec3(f,0)),px=shape(vec3(f.x+.012,f.y,0))-p0,py=shape(vec3(f.x,f.y+.012,0))-p0;
  vec3 n=side==0.?normalize(cross(px,py)):normalize(px*a.z+py*a.w);
  vN=R*n;vT=R*normalize(px);vP=c.xyz+R*p;vUV=a.xy;vE=side==0.?0.:1.;
  vK=B4.z+B4.w*B5.x*cos(B5.x*dot(f,B4.xy)+B5.y);
  float w=uV.w-vP.z,m=uV.z*uV.w/w;vec2 q=(vec2(uV.x*.5+vP.x*m,uV.y*.5-vP.y*m)-O.xy)*T.z+T.xy;
  gl_Position=vec4((q/uA*2.-1.),clamp((c.z-vP.z)/2.6,-1.,1.),1.);}`;

const FS_BILL = HEAD + `
in vec2 vUV;in vec3 vP,vN,vT;in float vK,vE;flat in int vI;
uniform sampler2D uF,uB,uN;uniform vec4 uKey;uniform float uCam;out vec4 o;
vec4 F(int k,int i){return texelFetch(uD,ivec2(k,i),0);}
// 别张钞票投下来的软影：把视线往主光拉，看有没有穿过那张纸
float shadow(int j,vec3 P,vec3 L){
  vec3 c=F(0,j).xyz,x=F(1,j).xyz,y=F(2,j).xyz,z=F(3,j).xyz;float dn=dot(L,z);dn=abs(dn)<.12?(dn<0.?-.12:.12):dn;
  float t=dot(c-P,z)/dn;if(t<.05)return 1.;
  vec3 q=P+L*t-c;vec2 h=abs(vec2(dot(q,x),dot(q,y))),w=vec2(.05+t*.085),e=smoothstep(vec2(BW,BH)*.5+w,vec2(BW,BH)*.5-w,h);
  return 1.-e.x*e.y*smoothstep(.05,.4,t)*mix(.88,.35,clamp(t/9.,0.,1.));}
float ggx(float nh,float r){float a=r*r,d=nh*nh*(a*a-1.)+1.;return a*a/(3.14159*d*d);}
void main(){
  vec4 tr=F(7,vI),ts=F(8,vI);vec2 fc=gl_FragCoord.xy-tr.xy;if(fc.x<0.||fc.y<0.||fc.x>ts.z||fc.y>ts.w)discard;
  vec4 q0=F(0,vI),q1=F(1,vI),q3=F(3,vI),tint=F(11,vI),oc=F(12,vI);
  bool fr=!gl_FrontFacing;vec3 V=normalize(vec3(0,0,uCam)-vP);
  vec2 nu=vUV;float flip=q0.w;if(flip>1.5)nu.y=1.-nu.y;if(mod(flip,2.)>.5)nu.x=1.-nu.x;       // 每张的皱褶翻个方向，看不出是同一张
  vec3 nm=texture(uN,nu).xyz;vec2 nx=(nm.xy*2.-1.)*q1.w;if(flip>1.5)nx.y=-nx.y;if(mod(flip,2.)>.5)nx.x=-nx.x;
  vec3 N=normalize(vN),T=normalize(vT-N*dot(vT,N)),Bt=cross(N,T);
  if(vE<.5){N=normalize(N+T*nx.x+Bt*nx.y);if(!fr)N=-N;}
  vec3 cf=texture(uF,vUV,-.55).rgb,cb=texture(uB,vec2(1.-vUV.x,vUV.y),-.55).rgb,A=fr?cf:cb;
  vec3 pap=vec3(.70,.725,.545);A=mix(A,pap,nm.z*.42*q1.w);cf=mix(cf,pap,nm.z*.3);
  vec3 thru=cf*cb*vec3(1.55,1.42,1.30);                                                          // 透光：两面的印刷会叠在一起
  if(vE>.5){A=vec3(.80,.80,.64);thru=vec3(.3);}
  A*=tint.rgb;
  vec3 Lk=uKey.xyz-vP;float d2=dot(Lk,Lk);vec3 L=Lk/sqrt(d2);float at=uKey.w/d2;
  float sh=1.;for(int i=0;i<3;i++){int j=int(oc[i]);if(j>=0)sh*=shadow(j,vP,L);}
  float side=(fr?1.:-1.)*vK,ao=1.-.42*smoothstep(0.,1.4,side);
  float nl=dot(N,L),nv=max(dot(N,V),.02);
  vec3 key=vec3(1.,.80,.50)*at*sh*q3.w,rimL=normalize(vec3(.78,.26,-.58)),rim=vec3(.13,.80,.46)*q3.w;
  float wrap=max(0.,(nl+.12)/1.12);wrap*=wrap*.35+.65;
  vec3 c=A*key*wrap*mix(.7,1.,ao)*2.75;
  c+=thru*key*max(0.,-nl*.92+.03)*1.10;
  vec3 Hh=normalize(L+V);float fre=pow(1.-max(dot(L,Hh),0.),5.),ink=1.-dot(A,vec3(.45));
  c+=key*max(nl,0.)*ggx(max(dot(N,Hh),0.),mix(.50,.36,ink))*(.04+.96*fre)*.9;
  float rl=dot(N,rimL);vec3 Hr=normalize(rimL+V);float fr2=pow(1.-max(dot(rimL,Hr),0.),5.);
  c+=rim*(A*max(0.,rl+.10)*1.35+thru*max(0.,-rl)*.26+max(rl+.05,0.)*ggx(max(dot(N,Hr),0.),.42)*(.05+.95*fr2)*1.6);
  vec3 amb=mix(vec3(.008,.016,.012),vec3(.040,.054,.043),N.y*.5+.5)+vec3(.036,.022,.008)*max(0.,-N.x*.8+N.z*.2);
  c+=A*amb*ao*mix(.8,1.,sh)*1.25;
  c+=vec3(.05,.11,.08)*pow(1.-nv,4.)*.6;
  c=mix(c,vec3(.0052,.0165,.0115),tint.a);                                                       // 远景沉进空气里
  c=c*(2.2*c+.05)/(c*(2.1*c+.62)+.16);                                                           // 电影曲线：暗部压黑，亮部收顺
  o=vec4(clamp(c,0.,1.),1.);}`;

// 每一格的方块：模糊 pass 画在图集里，叠图 pass 画在画面上
const VS_TILE = HEAD + `
uniform vec2 uA;uniform vec4 uV;uniform int uMode,uOff;flat out int vI;out vec2 vQ;
void main(){int i=gl_InstanceID+uOff;vI=i;vec4 T=texelFetch(uD,ivec2(7,i),0),O=texelFetch(uD,ivec2(8,i),0);
  vec2 c=vec2(gl_VertexID&1,gl_VertexID>>1);vQ=T.xy+c*O.zw;
  vec2 p=uMode==0?vQ/uA:(O.xy+c*O.zw/T.z)/uV.xy;gl_Position=vec4(p*2.-1.,0,1);}`;
const FS_BLUR = HEAD + `
uniform sampler2D uT;uniform vec2 uA;uniform float uRot;flat in int vI;in vec2 vQ;out vec4 o;
void main(){
  vec4 T=texelFetch(uD,ivec2(7,vI),0),O=texelFetch(uD,ivec2(8,vI),0),M=texelFetch(uD,ivec2(9,vI),0),J=texelFetch(uD,ivec2(10,vI),0);
  vec2 lo=T.xy+.5,hi=T.xy+O.zw-.5,q=vQ-T.xy-O.zw*.5,mv=M.xy+vec2(dot(J.xy,q),dot(J.zw,q));float ml=length(mv),cap=M.w;
  if(ml>cap)mv*=cap/ml;ml=min(ml,cap);
  float C=M.z*.72;mv*=.72;ml*=.72;int n=int(clamp((3.1416*C*C+2.*C*ml)/5.5+ml/1.6+1.,1.,30.));
  if(n<2){o=texture(uT,vQ/uA);return;}
  vec4 s=vec4(0);float fn=float(n);
  for(int i=0;i<n;i++){float f=float(i),r=sqrt((f+.5)/fn)*C,a=f*2.399963+uRot,t=fract((f+.5)*.618034+uRot*.37)-.5;
    if(C<.8)t=(f+.5)/fn-.5;
    s+=texture(uT,clamp(vQ+vec2(cos(a),sin(a))*r+mv*t,lo,hi)/uA);}
  o=s/fn;}`;
const FS_COMP = HEAD + `
uniform sampler2D uT,uM;uniform vec2 uA;uniform vec4 uV,uK;uniform int uHasM;flat in int vI;in vec2 vQ;out vec4 o;
vec4 S(vec2 p){return texture(uT,p/uA);}
void main(){
  vec4 T=texelFetch(uD,ivec2(7,vI),0),O=texelFetch(uD,ivec2(8,vI),0),K=texelFetch(uD,ivec2(12,vI),0);vec2 lo=T.xy+.5,hi=T.xy+O.zw-.5,p=clamp(vQ,lo,hi);
  if(T.z>.999)o=S(p);
  else{                                                                                          // 放大用三次 B 样条，糊得滑顺没有格子
    vec2 f=fract(p-.5),b=p-f,f2=f*f,f3=f2*f,w0=(1.-f)*(1.-f)*(1.-f)/6.,w1=(4.-6.*f2+3.*f3)/6.,w3=f3/6.,w2=1.-w0-w1-w3,g0=w0+w1,g1=w2+w3;
    vec2 h0=clamp(b-1.+w1/g0,lo,hi),h1=clamp(b+1.+w3/g1,lo,hi);
    o=(S(h0)*g0.x+S(vec2(h1.x,h0.y))*g1.x)*g0.y+(S(vec2(h0.x,h1.y))*g0.x+S(h1)*g1.x)*g1.y;}
  o*=K.w;vec2 s=gl_FragCoord.xy;
  if(uHasM>0&&texelFetch(uD,ivec2(0,vI),0).z<-6.)o*=1.-texture(uM,s/uV.xy).a;}`;
const VS_FULL = `#version 300 es
void main(){gl_Position=vec4(vec2(gl_VertexID&1,gl_VertexID>>1)*4.-1.,0,1);}`;
const FS_OUT = `#version 300 es
precision highp float;precision highp sampler2D;uniform sampler2D uT;uniform vec2 uS;uniform float uGlow;out vec4 o;
vec3 enc(vec3 c){return mix(c*12.92,1.055*pow(max(c,1e-5),vec3(1./2.4))-.055,step(.0031308,c));}
void main(){ivec2 p=ivec2(gl_FragCoord.x,uS.y-gl_FragCoord.y);vec4 s=texelFetch(uT,p,0);
  vec3 c=s.a>.002?enc(min(s.rgb/s.a,1.))*s.a:vec3(0);
  c=mix(c,enc(s.rgb),.30*s.a*(1.-s.a)*2.);
  if(uGlow>0.){vec2 u=vec2(gl_FragCoord.x,uS.y-gl_FragCoord.y)/uS;vec3 g=textureLod(uT,u,3.5).rgb*.5+textureLod(uT,u,5.).rgb*.5;c+=g*uGlow;}
  o=vec4(min(c,1.),s.a);}`;

// ---------- CPU 版的弯曲（跟着色器一样，用来算范围和速度） ----------
const P = new Float64Array(3);
function arcJS(dx, dy, k, am, q, ph) {
  const s = P[0] * dx + P[1] * dy, t = -P[0] * dy + P[1] * dx, h = s / 7, b = am * Math.sin(ph), o = P[2]; let X = 0, Z = 0, th;
  for (let i = 0; i < 7; i++) { const u = (i + .5) * h; th = k * u + am * Math.sin(q * u + ph) - b; X += Math.cos(th); Z += Math.sin(th); }
  th = k * s + am * Math.sin(q * s + ph) - b; X = X * h - o * Math.sin(th); P[0] = dx * X - dy * t; P[1] = dy * X + dx * t; P[2] = Z * h + o * Math.cos(th);
}
function shapeJS(x, y, s) {
  const l = Math.hypot(.8, 1), ex = s.cx * .8 / l, ey = s.cy / l, u = (x - s.cx * BW / 2) * ex + (y - s.cy * BH / 2) * ey + s.cs; let z = 0;
  if (u > 0) { const k = s.ck, th = k * u, m = Math.sin(th) / k - u; x += ex * m; y += ey * m; z = (1 - Math.cos(th)) / k; }
  const r = Math.sqrt(x * x + .0009), c = Math.cos(s.fold * .5), n = Math.sin(s.fold * .5); P[0] = x * c - z * n * x / r; P[1] = y; P[2] = (r - .03) * n + z * c;
  arcJS(-s.dy, s.dx, s.k2, 0, 1, 0); arcJS(s.dx, s.dy, s.k, s.am, s.q, s.ph);
}

// ---------- 每张钞票的「命」：出生时抽好全部参数，之后位置姿态只跟年龄有关 ----------
const NEAR = 2, MID = 1, FAR = 0;
function born(layer, r, env, u) {
  const b = { layer }, sg = () => r() < .5 ? -1 : 1, { W, U } = env;
  let vis = false;                                   // 是否落在文字区里（只有远景可以）
  if (layer === FAR) {
    vis = u.inKeep; b.z = vis ? -mix(58, 96, r()) : -mix(13, 46, Math.pow(r(), .8)); b.vy = mix(.55, .95, r()) * (vis ? 1.5 : 1.15); b.spin = mix(.7, 1.9, r());
  } else if (layer === MID) { b.z = mix(-4.2, 3.4, r()); b.vy = mix(.78, 1.18, r()); b.spin = mix(.8, 1.9, r()); }
  else { b.z = mix(11, 18.5, Math.pow(r(), 1.2)); b.vy = mix(1.9, 3.0, r()); b.spin = mix(1.4, 3.2, r()); }
  const s = CAM / (CAM - b.z), half = BW / 2 * s * U, yT = env.H / 2 / U / s, mg = 1.2 + (layer === NEAR ? .55 : 0);
  // 横向：先挑一段没有字的空位，起点终点都在里面
  let lo, hi; const k = env.keep, m = half * (layer === FAR ? .5 : .74);
  if (vis) { lo = k.x + half; hi = k.x + k.w - half; }
  else {
    const seg = []; if (!k) seg.push([-m * .5, W + m * .5]); else { if (k.x - m > m * .2) seg.push([-m * .4, k.x - m]); if (W + m * .55 > k.x + k.w + m) seg.push([k.x + k.w + m, W + m * .55]); }
    if (!seg.length) seg.push([W + m * .2, W + m * .6]);
    let tot = 0; for (const q of seg) tot += q[1] - q[0]; let g = u.x * tot; for (const q of seg) { lo = q[0]; hi = q[1]; if (g <= hi - lo) break; g -= hi - lo; }
    u = { x: clamp(g / (hi - lo), 0, 1) };
  }
  const wx = px => (px - W / 2) / U / s, xa = wx(mix(lo, hi, u.x)), span = (hi - lo) / U / s;
  let xb = xa + (r() - .62) * (layer === NEAR ? 2.0 : 1.7); xb = clamp(xb, wx(lo), wx(hi));
  b.L = (2 * yT + 2 * mg) / b.vy; b.x = xa; b.vx = (xb - xa) / b.L; b.y = yT + mg; b.vz = (r() - .5) * .25;
  b.ax = Math.min(span * .22, mix(.12, .42, r())); b.w = mix(1.5, 2.6, r()) * (layer === NEAR ? 1.3 : 1); b.ps = r() * TAU;
  pose(b, r, sg, layer); look(b, r, layer, vis); return b;
}
function pose(b, r, sg, layer) {
  const tumble = r() < .52; b.g0 = tumble ? (r() - .5) * 1.5 + (r() < .5 ? Math.PI : 0) : r() * TAU; b.g1 = sg() * mix(.04, tumble ? .22 : .42, r());
  b.a0 = r() * TAU; b.a1 = tumble ? sg() * b.spin : sg() * b.spin * .22; b.a2 = tumble ? .25 : mix(.45, .95, r()); b.b0 = (r() - .5) * 1.1; b.b1 = mix(.12, .38, r()); b.pb = r() * TAU;
  // 纸的弯法：一个主弯向（多半沿长边，有时斜的），加一点波，加一点反弯
  const dir = r() < .16 ? Math.PI / 2 + (r() - .5) * .5 : (r() - .5) * 1.25, short = Math.abs(Math.sin(dir)) > .9; b.dx = Math.cos(dir); b.dy = Math.sin(dir);
  b.k0 = sg() * mix(.26, 1.12, Math.pow(r(), 1.15)) * (short ? 1.8 : 1); b.k1 = mix(.10, .34, r()); b.am0 = mix(.14, .56, r()) * (short ? .4 : 1); b.q0 = TAU / mix(1.35, 2.7, r()); b.p0 = r() * TAU; b.p1 = sg() * mix(.5, 1.9, r());
  b.k2 = (r() - .5) * .34; b.fold0 = r() < .55 ? sg() * mix(.08, .55, r()) : (r() - .5) * .1; b.wf = mix(1.3, 2.7, r()); b.pf = r() * TAU;
  b.cx = sg(); b.cy = sg(); b.cs = mix(.26, .56, r()); b.ck = sg() * (r() < .65 ? mix(.25, .95, r()) : .06) / b.cs;
}
function look(b, r, layer, vis) {
  b.flip = Math.floor(r() * 4); b.wr = mix(.55, 1.25, r()); const age = r(), g = mix(.90, 1.06, r()); b.tr = g * mix(1.02, .97, age); b.tg = g; b.tb = g * mix(1.04, .84, age);
  b.ex = layer === NEAR ? mix(.62, 1.05, r()) : mix(.78, 1.16, r()); b.fog = layer === FAR ? clamp((-b.z - 8) / 95, 0, .62) : 0; b.op = 1; if (vis) { b.ex *= .5; b.fog = .55; b.op = .8; }
}
// 年龄 → 位置、姿态、弯度
const mk = () => ({ c: [0, 0, 0], R: new Float64Array(9), dx: 1, dy: 0, k: 0, am: 0, q: 1, ph: 0, k2: 0, fold: 0, cx: 1, cy: 1, cs: 0, ck: 1 });
function at(b, t, s) {
  const S = Math.sin(b.w * t + b.ps), C = Math.cos(b.w * t + b.ps); let x, y, z, a, g = b.g0 + b.g1 * t;
  if (b.burst) {                                       // 喷出来：空气阻力很快把速度吃掉，之后就自己飘下来
    const e = 1 - Math.exp(-t / b.T), n = Math.min(1, t * 1.1);
    x = b.x + b.ux * b.T * e + b.ax * (S - Math.sin(b.ps)) * n; y = b.y + b.uy * b.T * e - b.vy * (t - b.T * e) + b.ax * .22 * Math.cos(2 * (b.w * t + b.ps)) * n; z = b.z + b.uz * b.T * e;
    a = b.a0 + b.a1 * t + b.sp * .55 * (1 - Math.exp(-t / .55)); g += b.sg * .5 * (1 - Math.exp(-t / .5));
  } else { x = b.x + b.vx * t + b.ax * S; y = b.y - b.vy * t + b.ax * .22 * Math.cos(2 * (b.w * t + b.ps)); z = b.z + b.vz * t; a = b.a0 + b.a1 * t; }
  a += b.a2 * C; const be = b.b0 + b.b1 * Math.sin(b.w * .7 * t + b.pb); g += b.ax * .5 * C;
  s.c[0] = x; s.c[1] = y; s.c[2] = z;
  const cg = Math.cos(g), sg = Math.sin(g), ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(be), sb = Math.sin(be), R = s.R;
  R[0] = cg * cb; R[1] = sg * cb; R[2] = -sb;                                         // 长边
  R[3] = cg * sb * sa - sg * ca; R[4] = sg * sb * sa + cg * ca; R[5] = cb * sa;       // 短边
  R[6] = cg * sb * ca + sg * sa; R[7] = sg * sb * ca - cg * sa; R[8] = cb * ca;       // 法线
  s.dx = b.dx; s.dy = b.dy; s.cx = b.cx; s.cy = b.cy; s.cs = b.cs; s.ck = b.ck; s.k = b.k0 * (1 + .38 * Math.sin(b.wf * t + b.pf)) + b.k1 * Math.sin(b.wf * .63 * t + b.p0); s.am = b.am0; s.q = b.q0; s.ph = b.p0 + b.p1 * t; s.k2 = b.k2; s.fold = b.fold0 * (1 + .25 * S);
}

/** 建立飞钞。
 * canvas   要叠在最上面的 <canvas>（CSS 自己定大小，透明底）
 * textures {front, back, normal}：网址 / data: / Image / ImageBitmap / canvas 都可以
 * seed     换一个数字就换一场
 * count    画面上大约同时有几张（预设 34）
 * loop     循环秒数（预设 6，首尾无缝）；给 0 或 false = 即时模式，一直不重复地飘
 * keepOut  文字区 {x,y,w,h}（CSS px，对应 resize 的 w,h）或 (w,h)=>矩形；null = 不避开。预设左边 60%
 * 其他：glow 泛光 0~1、mask 挡远景的图（alpha=字的形状，远景钞票会躲到字后面）、speed 快慢、aperture 景深强弱 */
export async function createBills({ canvas, textures, seed = 7, count = 34, loop = 6, keepOut, glow = .5, mask = null, speed = 1, aperture = 1, shutter = .03, preserveDrawingBuffer = false } = {}) {
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer, powerPreference: 'high-performance' });
  if (!gl) throw new Error('这个浏览器没有 WebGL2');
  const load = async s => { if (typeof s !== 'string') { if (s && s.decode && !s.complete) await s.decode(); return s; } const im = new Image(); if (!/^(data|blob):/.test(s)) im.crossOrigin = 'anonymous'; im.src = s; await im.decode(); return im; };
  const [iF, iB, iN, iM] = await Promise.all([load(textures.front), load(textures.back), load(textures.normal), mask ? load(mask) : null]);
  let res, W = 0, H = 0, dpr = 1, VW = 0, VH = 0, env = null, streams = [], dead = false, lost = false, lastT = null, clock = 0, bursts = [], burstId = 0;
  const live = !(loop > 0), period = live ? 6 : loop, data = new Float32Array(MAXB * ROW * 4), cache = new Map(), s1 = mk(), s2 = mk(), KMAX = Math.ceil(40 / period);

  const prog = (v, f) => {
    const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); gl.attachShader(p, h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(h)); gl.deleteShader(h); }
    gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); } return { p, u };
  };
  const tex = (fmt, w, h, min, mag, img, levels) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    if (img) { gl.texImage2D(gl.TEXTURE_2D, 0, fmt, gl.RGBA, gl.UNSIGNED_BYTE, img); gl.generateMipmap(gl.TEXTURE_2D); } else gl.texStorage2D(gl.TEXTURE_2D, levels || 1, fmt, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, min], [gl.TEXTURE_MAG_FILTER, mag], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v); return t;
  };
  const fbo = t => { const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0); return f; };

  function setup() {
    const r = res = { AW: 0, AH: 0 }; r.bill = prog(VS_BILL, FS_BILL); r.blur = prog(VS_TILE, FS_BLUR); r.comp = prog(VS_TILE, FS_COMP); r.out = prog(VS_FULL, FS_OUT);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    const L = gl.LINEAR, LM = gl.LINEAR_MIPMAP_LINEAR; r.tF = tex(gl.SRGB8_ALPHA8, 0, 0, LM, L, iF); r.tB = tex(gl.SRGB8_ALPHA8, 0, 0, LM, L, iB); r.tN = tex(gl.RGBA8, 0, 0, LM, L, iN); r.tM = iM ? tex(gl.RGBA8, 0, 0, LM, L, iM) : null;
    const an = gl.getExtension('EXT_texture_filter_anisotropic'); if (an) for (const t of [r.tF, r.tB, r.tN]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT))); }
    r.tD = tex(gl.RGBA32F, ROW, MAXB, gl.NEAREST, gl.NEAREST);
    // 纸面网格 + 四边的厚度
    const NX = 34, NY = 14, v = [], ix = []; for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) v.push(i / NX, j / NY, 0, 0, 0);
    for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i, b = a + NX + 1; ix.push(a, b, a + 1, a + 1, b, b + 1); }
    const strip = (n, f) => { const o = v.length / 5; for (let i = 0; i <= n; i++) { const [u, w, x, y] = f(i / n); v.push(u, w, x, y, 1, u, w, x, y, -1); } for (let i = 0; i < n; i++) { const a = o + i * 2; ix.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); } };
    strip(NX, t => [t, 0, 0, 1]); strip(NX, t => [t, 1, 0, -1]); strip(NY, t => [0, t, -1, 0]); strip(NY, t => [1, t, 1, 0]);
    r.vao = gl.createVertexArray(); gl.bindVertexArray(r.vao); r.vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, r.vb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.FLOAT, false, 20, 16);
    r.ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, r.ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW); r.n = ix.length; r.vao0 = gl.createVertexArray(); gl.bindVertexArray(null);
    r.ms = Math.min(4, gl.getParameter(gl.MAX_SAMPLES)); r.maxA = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 2048);
  }
  const drop = (...a) => { for (const [k, f] of a) if (res[k]) { gl[f](res[k]); res[k] = null; } };
  function atlas(h) {
    const r = res; drop(['tA', 'deleteTexture'], ['t2', 'deleteTexture'], ['fA', 'deleteFramebuffer'], ['f2', 'deleteFramebuffer'], ['fM', 'deleteFramebuffer'], ['rC', 'deleteRenderbuffer'], ['rZ', 'deleteRenderbuffer']);
    r.AW = r.maxA; r.AH = h; r.tA = tex(gl.SRGB8_ALPHA8, r.AW, h, gl.LINEAR, gl.LINEAR); r.t2 = tex(gl.SRGB8_ALPHA8, r.AW, h, gl.LINEAR, gl.LINEAR); r.fA = fbo(r.tA); r.f2 = fbo(r.t2);
    r.fM = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, r.fM);
    r.rC = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r.rC); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, r.ms, gl.SRGB8_ALPHA8, r.AW, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, r.rC);
    r.rZ = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, r.rZ); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, r.ms, gl.DEPTH_COMPONENT24, r.AW, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, r.rZ);
  }
  function scene() { const r = res; drop(['tS', 'deleteTexture'], ['fS', 'deleteFramebuffer']); r.lv = Math.max(1, Math.floor(Math.log2(Math.max(VW, VH)))); r.tS = tex(gl.SRGB8_ALPHA8, VW, VH, glow > 0 ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR, gl.LINEAR, null, glow > 0 ? r.lv : 1); r.fS = fbo(r.tS); }

  function plan() {
    // 依照 count 分配远中近；每条「流」每个周期放一张
    const U = W / UNITS, k = typeof keepOut === 'function' ? keepOut(W, H) : keepOut === undefined ? { x: 0, y: 0, w: W * .6, h: H } : keepOut; env = { W, H, U, keep: k }; streams = []; cache.clear();
    const add = (layer, vis, avg, inKeep) => { const n = Math.max(vis > 0 ? 1 : 0, Math.round(vis * period / avg)), o = rand(hash(seed, layer * 7 + (inKeep ? 3 : 0), 5)), x0 = o(), t0 = o(); for (let i = 0; i < n; i++) streams.push({ layer, inKeep, id: streams.length, x: (x0 + i * .618034) % 1, off: ((t0 + i / n * 1.0 + (i * .381966) % 1 * .35 + o() * .10) % 1) * period }); };
    const h = H / U, midT = (h + 2.4) / .98; add(NEAR, count * .055, (h * .5 + 3.5) / 2.4 * .8); add(MID, count * .33, midT * .86); add(FAR, count * .45, (h * 1.95 + 2.4) / .86 * .85); if (k) add(FAR, count * .10, (h * 3.5 + 2.4) / 1.12 * .85, true);
  }
  function life(st, n) {
    const id = live ? st.id * 65536 + (n & 65535) : st.id; let b = cache.get(id);
    if (!b) { const r = rand(hash(seed, st.id, live ? n : 0)); b = born(st.layer, r, env, { x: live ? (st.x + n * .754878 % 1 + 1) % 1 : st.x, inKeep: st.inKeep }); if (cache.size > 600) cache.clear(); cache.set(id, b); } return b;
  }

  const list = [], G = [[0, 0, true]]; for (let i = 0; i < MAXB; i++) list.push({}); for (const e of [-.5, .5]) { for (let i = 0; i < 9; i++) G.push([(i / 8 - .5) * BW, e * BH, i % 4 === 0]); for (const y of [-.25, 0, .25]) G.push([e * BW, y * BH, y === 0]); }
  const px = (s, o) => { const w = CAM - (s.c[2] + s.R[2] * P[0] + s.R[5] * P[1] + s.R[8] * P[2]), m = env.U * dpr * CAM / Math.max(w, 1.5); o[0] = VW / 2 + (s.c[0] + s.R[0] * P[0] + s.R[3] * P[1] + s.R[6] * P[2]) * m; o[1] = VH / 2 - (s.c[1] + s.R[1] * P[0] + s.R[4] * P[1] + s.R[7] * P[2]) * m; };
  const A = [0, 0], B = [0, 0], C0 = [0, 0];
  // 算一张：屏幕范围、模糊半径、速度场（仿射拟合）
  function put(b, age, n) {
    if (n >= MAXB) return n; const e = list[n], h = shutter / 2, s0 = e.s || (e.s = mk()); at(b, age, s0); at(b, age - h, s1); at(b, age + h, s2); const z = s0.c[2]; if (z > CAM - 4) return n;
    let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, mx = 0, my = 0, sx = 0, sy = 0, mm = 0, k = 0; const q = [];
    for (const g of G) {
      shapeJS(g[0], g[1], s0); px(s0, C0); x0 = Math.min(x0, C0[0]); x1 = Math.max(x1, C0[0]); y0 = Math.min(y0, C0[1]); y1 = Math.max(y1, C0[1]);
      if (g[2]) { shapeJS(g[0], g[1], s1); px(s1, A); shapeJS(g[0], g[1], s2); px(s2, B); const vx = B[0] - A[0], vy = B[1] - A[1]; q.push(C0[0], C0[1], vx, vy); sx += C0[0]; sy += C0[1]; mx += vx; my += vy; mm = Math.max(mm, Math.hypot(vx, vy)); k++; }
    }
    const S = env.U * dpr * CAM / (CAM - z), grow = .075 * S + 1.5; x0 -= grow; x1 += grow; y0 -= grow; y1 += grow;
    const dz = Math.max(0, Math.abs(z) - 1.3), coc = Math.min(.26 * aperture * env.U * dpr * dz / (CAM - z) * (z < 0 ? .34 : 1), 90 * dpr), cap = 110 * dpr; mm = Math.min(mm, cap); if (coc < .7) mm = mm < 1.5 * dpr ? 0 : mm;
    const pad = (coc < .7 ? 0 : coc * 1.44) + mm * .76;            // 模糊分两趟，每趟半径 0.72 倍，加起来会扩到 1.44 倍；留少了就会切出直边
    if (x1 + pad < 0 || x0 - pad > VW || y1 + pad < 0 || y0 - pad > VH) return n;
    sx /= k; sy /= k; mx /= k; my /= k; let a = 0, bb = 0, d = 0, e0 = 0, e1 = 0, e2 = 0, e3 = 0;
    for (let i = 0; i < q.length; i += 4) { const X = q[i] - sx, Y = q[i + 1] - sy, vx = q[i + 2] - mx, vy = q[i + 3] - my; a += X * X; bb += X * Y; d += Y * Y; e0 += vx * X; e1 += vx * Y; e2 += vy * X; e3 += vy * Y; }
    const lam = (a + d) * .02 + 4; a += lam; d += lam; const D = a * d - bb * bb;
    Object.assign(e, { b, z, x0, y0, x1, y1, coc: coc < .7 ? 0 : coc, mm, cap, pad, sx, sy, mx, my, J0: (e0 * d - e1 * bb) / D, J1: (e1 * a - e0 * bb) / D, J2: (e2 * d - e3 * bb) / D, J3: (e3 * a - e2 * bb) / D }); const jn = Math.hypot(e.J0, e.J1, e.J2, e.J3), jc = jn > .42 ? .42 / jn : 1; e.J0 *= jc; e.J1 *= jc; e.J2 *= jc; e.J3 *= jc;
    e.r = Math.min(1, e.coc > 8 ? 8 / e.coc : 1, mm > 30 ? 30 / mm : 1); return n + 1;
  }
  // 装箱：高的先排，一层一层放；放不下就整体缩一点
  function pack(v, f) {
    let x = 1, y = 1, row = 0; const { AW, AH } = res; const o = v.slice().sort((a, b) => (b.y1 - b.y0 + 2 * b.pad) * b.r - (a.y1 - a.y0 + 2 * a.pad) * a.r);
    for (const e of o) {
      const r = e.rr = Math.min(1, e.r * f), g = e.pad + (e.pad > 0 ? 5 : 3) / r; e.ox = Math.floor(Math.max(e.x0 - g, -g - 2)); e.oy = Math.floor(Math.max(e.y0 - g, -g - 2)); e.tw = Math.ceil((Math.min(e.x1 + g, VW + g + 2) - e.ox) * r); e.th = Math.ceil((Math.min(e.y1 + g, VH + g + 2) - e.oy) * r);
      if (e.tw > AW - 2) return false; if (x + e.tw + 1 > AW) { x = 1; y += row + 1; row = 0; } if (y + e.th + 1 > AH) return false; e.tx = x; e.ty = y; x += e.tw + 1; row = Math.max(row, e.th);
    } return true;
  }
  const KEY = [11.5, 12.5, 9];
  function draw(t) {
    if (dead || lost || !W) return; const r = res;
    if (lastT !== null) { const d = t - lastT; clock += live ? Math.max(0, d) : d >= 0 && d < period * .75 ? d : pmod(d, period); } lastT = t;
    let n = 0; const T = live ? t * speed : pmod(t, period);
    for (const st of streams) { const p = T + st.off, c = Math.floor(p / period), a0 = p - c * period; for (let k = 0; k < KMAX; k++) { const b = life(st, c - k), age = a0 + k * period; if (age < b.L) n = put(b, age, n); } }
    if (bursts.length) { bursts = bursts.filter(b => clock - b.t0 < b.L); for (const b of bursts) { const a = clock - b.t0; if (a >= 0) n = put(b, a, n); } }
    const v = list.slice(0, n).sort((a, b) => a.z - b.z); let f = 1; if (!r.AH) atlas(512);
    while (!pack(v, f)) { if (r.AH < r.maxA && (r.AH < 1024 * Math.max(1, dpr) || f < .7)) atlas(r.AH * 2); else f *= .9; }
    // 糊的排前面，这样模糊 pass 只画那几格；叠图照远近顺序用另一份
    v.forEach((e, i) => e.i = i); let nb = 0, D = data;
    v.forEach((e, i) => {
      const o = i * ROW * 4, s = e.s, b = e.b, q = e.rr, R = s.R, k = env.keep; D[o] = s.c[0]; D[o + 1] = s.c[1]; D[o + 2] = s.c[2]; D[o + 3] = b.flip;
      D[o + 4] = R[0]; D[o + 5] = R[1]; D[o + 6] = R[2]; D[o + 7] = b.wr; D[o + 8] = R[3]; D[o + 9] = R[4]; D[o + 10] = R[5]; D[o + 11] = s.fold; D[o + 12] = R[6]; D[o + 13] = R[7]; D[o + 14] = R[8]; D[o + 15] = b.ex;
      D[o + 16] = s.dx; D[o + 17] = s.dy; D[o + 18] = s.k; D[o + 19] = s.am; D[o + 20] = s.q; D[o + 21] = s.ph; D[o + 22] = s.k2; D[o + 23] = 0; D[o + 24] = b.cx; D[o + 25] = b.cy; D[o + 26] = b.cs; D[o + 27] = b.ck;
      D[o + 28] = e.tx; D[o + 29] = e.ty; D[o + 30] = q; D[o + 31] = 0; D[o + 32] = e.ox; D[o + 33] = e.oy; D[o + 34] = e.tw; D[o + 35] = e.th;
      const mxx = e.ox + e.tw / q / 2 - e.sx, myy = e.oy + e.th / q / 2 - e.sy; D[o + 36] = (e.mx + e.J0 * mxx + e.J1 * myy) * q; D[o + 37] = (e.my + e.J2 * mxx + e.J3 * myy) * q; D[o + 38] = e.coc * q; D[o + 39] = e.mm * 1.05 * q;
      D[o + 40] = e.J0; D[o + 41] = e.J1; D[o + 42] = e.J2; D[o + 43] = e.J3; D[o + 44] = b.tr; D[o + 45] = b.tg; D[o + 46] = b.tb; D[o + 47] = b.fog;
      // 找挡住主光的钞票（最多 3 张）
      let oc = [-1, -1, -1], od = [9, 9, 9]; const cx = s.c[0], cy = s.c[1], cz = s.c[2]; let lx = KEY[0] - cx, ly = KEY[1] - cy, lz = KEY[2] - cz; const ll = Math.hypot(lx, ly, lz); lx /= ll; ly /= ll; lz /= ll;
      for (let j = 0; j < n; j++) if (j !== i) { const w = v[j].s.c, ax = w[0] - cx, ay = w[1] - cy, az = w[2] - cz, tt = ax * lx + ay * ly + az * lz; if (tt < .1 || tt > 11) continue; const dd = Math.hypot(ax - lx * tt, ay - ly * tt, az - lz * tt); if (dd < 1.9 && dd < od[2]) { let m = 2; while (m > 0 && od[m - 1] > dd) { od[m] = od[m - 1]; oc[m] = oc[m - 1]; m--; } od[m] = dd; oc[m] = j; } }
      D[o + 48] = oc[0]; D[o + 49] = oc[1]; D[o + 50] = oc[2]; let op = b.op; if (b.t0 !== undefined) op *= clamp((b.L - (clock - b.t0)) * 2, 0, 1); D[o + 51] = op;
      e.blur = e.coc > 0 || e.mm > 0; if (e.blur) nb++;
    });
    const U4 = (u, a, b, c, d) => gl.uniform4f(u, a, b, c, d), bind = (u, t) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); };
    bind(0, r.tD); if (n) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, n, gl.RGBA, gl.FLOAT, D);
    // 1 画钞票
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.fM); gl.viewport(0, 0, r.AW, r.AH); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
    let p = r.bill; gl.useProgram(p.p); gl.uniform1i(p.u.uD, 0); bind(1, r.tF); bind(2, r.tB); bind(3, r.tN); gl.uniform1i(p.u.uF, 1); gl.uniform1i(p.u.uB, 2); gl.uniform1i(p.u.uN, 3);
    U4(p.u.uV, VW, VH, env.U * dpr, CAM); gl.uniform2f(p.u.uA, r.AW, r.AH); U4(p.u.uKey, ...KEY, 300); gl.uniform1f(p.u.uCam, CAM); gl.bindVertexArray(r.vao); if (n) gl.drawElementsInstanced(gl.TRIANGLES, r.n, gl.UNSIGNED_SHORT, 0, n);
    gl.disable(gl.DEPTH_TEST); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, r.fM); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, r.fA); gl.blitFramebuffer(0, 0, r.AW, r.AH, 0, 0, r.AW, r.AH, gl.COLOR_BUFFER_BIT, gl.NEAREST); gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
    // 2、3 景深 + 动态模糊（两次小模糊叠起来，比一次大的滑顺）
    gl.bindVertexArray(r.vao0); if (nb) { p = r.blur; gl.useProgram(p.p); gl.uniform1i(p.u.uD, 0); gl.uniform1i(p.u.uT, 1); gl.uniform2f(p.u.uA, r.AW, r.AH); gl.uniform1i(p.u.uMode, 0);
      for (const [src, dst, rot] of [[r.tA, r.f2, .4], [r.t2, r.fA, 2.1]]) { gl.bindFramebuffer(gl.FRAMEBUFFER, dst); bind(1, src); gl.uniform1f(p.u.uRot, rot); for (let i = 0; i < n;) { if (!v[i].blur) { i++; continue; } let j = i; while (j < n && v[j].blur) j++; gl.uniform1i(p.u.uOff, i); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, j - i); i = j; } } }
    // 4 由远到近叠起来（线性光）
    gl.bindFramebuffer(gl.FRAMEBUFFER, r.fS); gl.viewport(0, 0, VW, VH); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); p = r.comp; gl.useProgram(p.p); gl.uniform1i(p.u.uD, 0); bind(1, r.tA); gl.uniform1i(p.u.uT, 1); gl.uniform1i(p.u.uHasM, r.tM ? 1 : 0); if (r.tM) bind(2, r.tM); gl.uniform1i(p.u.uM, r.tM ? 2 : 1);
    gl.uniform2f(p.u.uA, r.AW, r.AH); U4(p.u.uV, VW, VH, 0, 0); gl.uniform1i(p.u.uMode, 1); gl.uniform1i(p.u.uOff, 0); if (n) gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n); gl.disable(gl.BLEND);
    // 5 输出
    bind(1, r.tS); if (glow > 0) gl.generateMipmap(gl.TEXTURE_2D); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, VW, VH); p = r.out; gl.useProgram(p.p); gl.uniform1i(p.u.uT, 1); gl.uniform2f(p.u.uS, VW, VH); gl.uniform1f(p.u.uGlow, glow * .10); gl.drawArrays(gl.TRIANGLES, 0, 3);
    draw.info = { bills: n, blurred: nb, atlas: [r.AW, r.AH], scale: f };
  }
  function resize(w, h, d = globalThis.devicePixelRatio || 1) {
    if (!(w > 0 && h > 0)) return; W = w; H = h; dpr = clamp(d, .5, 2); const a = Math.max(1, Math.round(w * dpr)), b = Math.max(1, Math.round(h * dpr)), ch = a !== VW || b !== VH; VW = a; VH = b; if (canvas.width !== a) canvas.width = a; if (canvas.height !== b) canvas.height = b; plan(); if (ch && !lost) scene();
  }
  function burst(x, y, n = 28) {
    if (!env) return; const r = rand(hash(seed, 9001, burstId++)), { U } = env, x0 = (x - W / 2) / U, y0 = (H / 2 - y) / U, k = env.keep, sg = () => r() < .5 ? -1 : 1;
    for (let i = 0; i < n && bursts.length < 170; i++) {
      const f = r(), layer = f < .13 ? NEAR : f < .80 ? MID : FAR, b = { layer, burst: 1, x: x0 + (r() - .5) * .25, y: y0 + (r() - .5) * .2, z: 0, t0: clock + i / n * .22 + r() * .05 };
      b.T = mix(.34, .52, r()); b.uz = (layer === NEAR ? mix(8, 14, r()) : layer === MID ? mix(-3.5, 3.5, r()) : -mix(12, 26, r())) / b.T; const an = (r() - .5) * 2.3 + .10, po = mix(2.2, 6.4, Math.pow(r(), .8)); b.ux = Math.sin(an) * po / b.T; b.uy = (Math.cos(an) * po * .8 + .5) / b.T;
      const zE = b.uz * b.T, s = CAM / (CAM - zE);
      // 落点避开文字：中景近景都改飞到旁边的空位
      if (layer !== FAR && k) { const m = BW / 2 * s * U * .7, xe = W / 2 + (b.x + b.ux * b.T) * U * s, A0 = k.x - m, B0 = k.x + k.w + m; if (xe > A0 && xe < B0) { const left = A0 > m && xe - A0 < B0 - xe, tx = left ? A0 * r() : mix(B0, W + m * .5, r()); b.ux = ((tx - W / 2) / U / s - b.x) / b.T; } }
      b.vy = mix(1.25, 2.1, r()) * (layer === NEAR ? 1.25 : 1); b.spin = mix(1.4, 3.2, r()); b.sp = sg() * mix(5, 15, r()); b.sg = (r() - .5) * 5; b.ax = mix(.12, .40, r()); b.w = mix(1.9, 3.1, r()); b.ps = r() * TAU; b.vx = b.vz = 0;
      pose(b, r, sg, layer); look(b, r, layer, false); b.z = 0; if (layer === FAR) b.fog = .2; const top = b.y + b.uy * b.T, bot = -(H / 2 / U / s + 1.5); b.L = b.T + (top - bot) / b.vy + .6; bursts.push(b);
    }
  }
  const onLost = e => { e.preventDefault(); lost = true; }, onBack = () => { lost = false; setup(); if (W) scene(); };
  canvas.addEventListener('webglcontextlost', onLost); canvas.addEventListener('webglcontextrestored', onBack);
  function dispose() { if (dead) return; dead = true; canvas.removeEventListener('webglcontextlost', onLost); canvas.removeEventListener('webglcontextrestored', onBack); const r = res; for (const k of ['tF', 'tB', 'tN', 'tM', 'tD', 'tA', 't2', 'tS']) if (r[k]) gl.deleteTexture(r[k]); for (const k of ['fA', 'f2', 'fM', 'fS']) if (r[k]) gl.deleteFramebuffer(r[k]); for (const k of ['rC', 'rZ']) if (r[k]) gl.deleteRenderbuffer(r[k]); for (const k of ['bill', 'blur', 'comp', 'out']) gl.deleteProgram(r[k].p); gl.deleteBuffer(r.vb); gl.deleteBuffer(r.ib); gl.deleteVertexArray(r.vao); gl.deleteVertexArray(r.vao0); cache.clear(); bursts = []; }
  setup(); if (canvas.clientWidth && canvas.clientHeight) resize(canvas.clientWidth, canvas.clientHeight);
  return { resize, draw, burst, dispose, get info() { return draw.info; } };
}
