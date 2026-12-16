export function art(c:HTMLCanvasElement,p:number){
const g=c.getContext('2d')!;c.width=2200;c.height=600;
let sky=g.createLinearGradient(0,0,0,600);sky.addColorStop(0,'#17394d');sky.addColorStop(1,'#c3a88a');g.fillStyle=sky;g.fillRect(0,0,2200,600);
let seed=p+53;function rand(){return(seed=seed*16807%2147483647)/2147483647}
g.fillStyle='#ffffff75';for(let n=0;n<200;n++)g.fillRect(rand()*2200,rand()*360,2,2)
g.fillStyle=['#ff975a','#ffd691','#ffb69c'][p%3];g.beginPath();g.arc(1740,204,121,0,7);g.fill();
for(let j=0;j<5;j++){
let a=rand()*6,b=rand()*8,peak=1400+rand()*710;
const h=(x:number)=>260+j*72+56*Math.sin(x/160+a)+25*Math.sin(x/64+b)+7*Math.sin(x/14+a)+3*Math.sin(x/4)-Math.max(0,170-Math.abs(x-peak)*.63);
g.beginPath();g.moveTo(0,650);for(let x=0;x<=2200;x+=2)g.lineTo(x,h(x));g.lineTo(2200,650);g.closePath();g.fillStyle=['#597484','#39586b','#24455a','#18364a','#112637'][j];g.fill();
g.strokeStyle=['#eaf7f5ae','#bdd7dc80','#aac9d47a','#9ebec951','#91b0be44'][j];g.lineWidth=1.45;
for(let k=0;k<66;k++){g.beginPath();for(let x=0;x<=2200;x+=4)g.lineTo(x,h(x)+k*(7+2*Math.sin(x/100+b))+Math.sin(k/5)*5);g.stroke()}
}}
