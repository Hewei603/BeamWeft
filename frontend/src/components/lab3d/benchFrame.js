// Keep geometry in registered millimetres until the final display transform.
// The scene builder also needs this fit to label the optional T guide.
export function station(leg,z) {
  const d=z-leg.start;
  return {x:leg.x+d*Math.cos(leg.angle),y:leg.y+d*Math.sin(leg.angle)};
}

// A typical stand occupies 16 display units along the rail. Aim for 20 per
// mount on a long train, leaving the usual 300-unit fit for shorter ones.
export function mountSpacingFactor(items=[]) {
  const count=items.filter(i=>i.kind!=='source'&&i.kind!=='probe').length;
  return Math.max(1,20*count/300);
}

export function tableFrame(min,max,routes3d,items) {
  let left=Infinity,right=-Infinity,near=-Infinity,far=Infinity;
  for(const legs of Object.values(routes3d||{})){
    for(const leg of legs){
      const end=station(leg,leg.end);
      left=Math.min(left,leg.x,end.x);
      right=Math.max(right,leg.x,end.x);
      near=Math.max(near,leg.y,end.y);
      far=Math.min(far,leg.y,end.y);
    }
  }
  if(!Number.isFinite(left)){
    left=min;right=max;
    near=far=0;
  }
  // A single uniform transform for every arm and both beam radii.
  const scale=mountSpacingFactor(items)*Math.min(300/(right-left),168/(near-far));
  return {x:(left+right)/2,y:(near+far)/2,scale:Number.isFinite(scale)&&scale>0?scale:1};
}

export const frameScale=(min,max,routes3d,items)=>tableFrame(min,max,routes3d,items).scale;

// A branch is independent of the main train until its registered join.
// Find the outgoing leg at a fold, and the last leg at the end mirror.
export function routeLeg(legs,z) {
  return legs?.find(leg=>z<leg.end)??legs?.at(-1);
}

function cut(points,start,end){
  let lo=0,hi=points.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(points[mid][0]<start)lo=mid+1;
    else hi=mid;
  }
  const boundary=z=>{
    const a=points[lo-1],b=points[lo];
    const mix=(z-a[0])/(b[0]-a[0]);
    return a.map((v,i)=>i===0?z:v+(b[i]-v)*mix);
  };
  const part=[];
  if(lo>0&&points[lo][0]>start)part.push(boundary(start));
  while(lo<points.length&&points[lo][0]<=end)part.push(points[lo++]);
  if(lo<points.length&&points[lo-1][0]<end)part.push(boundary(end));
  return part;
}

// Split before triangulation. The incoming and outgoing cross sections at a
// mirror share a centre but have different normals. No diagonal joins.
export function splitTrace(points,legs){
  if(!points.length)return [];
  if(!legs?.length)return [{points}];
  if(points.length===1)return [{points,leg:routeLeg(legs,points[0][0])}];
  const left=points[0][0],right=points.at(-1)[0];
  const result=[];
  for(const leg of legs){
    const start=Math.max(left,leg.start),end=Math.min(right,leg.end);
    if(end>start)result.push({leg,points:left===start&&right===end?points:cut(points,start,end)});
  }
  return result;
}
