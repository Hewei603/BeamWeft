import test from 'node:test';
import assert from 'node:assert/strict';
import {boundingBox,chainBoxes,chainCamera,chainIssues,chainPathGeometry,chainPlaneX,chooseChainOpening,graphRecord,interLayoutTransfers,replaceChainEdge,withoutChainNode,zoomChainCamera} from '../src/components/systemChainModel.js';

const layout=(uid)=>({uid,kind:'layout',label:uid,project:{system:{mode:'single_pass',elements:[{uid:'gap',kind:'space',length_mm:25}]},observation_planes:[{uid:'plane',target_uid:'gap',depth_mm:12}]}});
const study=uid=>({uid,kind:'study',label:uid,method:'a_method',inputs:{}});
const graph={title:'Independent test system',nodes:[layout('pump'),study('cavity'),study('converter')],
  edges:[{from_node:'pump',from_port:'v1/layout',to_node:'cavity',to_input:'layout'},{from_node:'cavity',from_port:'waveform',to_node:'converter',to_input:'waveform'}]};

test('cycle and duplicate-input detection do not confuse independent branches',()=>{
  assert.deepEqual(chainIssues(graph),[]);
  assert.deepEqual(chainIssues({...graph,edges:[...graph.edges,{from_node:'converter',from_port:'power',to_node:'cavity',to_input:'power'}]}),['cycle']);
  assert.deepEqual(chainIssues({...graph,edges:[...graph.edges,{from_node:'pump',from_port:'power',to_node:'converter',to_input:'waveform'}]}),['duplicate_input']);
  assert.deepEqual(chainIssues({...graph,edges:[...graph.edges,{from_node:'absent',from_port:'power',to_node:'converter',to_input:'power'}]}),['invalid_edge']);
});

test('replacing an input source retains all unrelated graph state',()=>{
  const before={...graph,metadata:{evidence:'unchanged'},physical_links:[{from:{node:'pump'},to:{node:'cavity'},basis:'measured placement'}]};
  const updated=replaceChainEdge(before,{from_node:'pump',from_port:'waveform',to_node:'converter',to_input:'waveform'});
  assert.equal(updated.edges.length,2);assert.equal(updated.edges[1].from_node,'pump');
  assert.equal(updated.nodes,before.nodes);assert.equal(updated.physical_links,before.physical_links);assert.equal(updated.metadata,before.metadata);
  assert.equal(before.edges[1].from_node,'cavity');
});

test('removing a section clears its physical links and stage association, preserving other identities',()=>{
  const before={...graph,nodes:[layout('pump'),{...study('cavity'),section:'pump'},layout('output')],
    physical_links:[{from:{node:'pump',plane_uid:'plane'},to:{node:'output',plane_uid:'plane'},basis:'registered'}]};
  const updated=withoutChainNode(before,'pump');
  assert.deepEqual(updated.nodes.map(node=>node.uid),['cavity','output']);assert.equal(updated.nodes[0].section,null);
  assert.deepEqual(updated.physical_links,[]);assert.equal(updated.edges.some(edge=>edge.from_node==='pump'||edge.to_node==='pump'),false);
  assert.equal(before.nodes.length,3);
});

test('overview includes entire physical paths, observations and explicit placement in fit bounds',()=>{
  const node=layout('optics');node.project.incident_paths=[{uid:'branch',elements:Array.from({length:14},(_,i)=>({uid:'e'+i,length_mm:10}))}];
  node.project.observation_planes=Array.from({length:11},(_,i)=>({uid:'p'+i}));node.position={x:-400,y:800};
  const boxes=chainBoxes({nodes:[node,study('compute')],edges:[]}),bounds=boundingBox(boxes);
  assert.equal(boxes[0].x,-400);assert.equal(boxes[0].y,800);
  assert.ok(boxes[0].width>=11*150+80);assert.ok(boxes[0].height>=110+2*116+70);
  assert.ok(bounds.x<=boxes[0].x&&bounds.y<=boxes[0].y);
  for(const box of boxes)assert.ok(box.x+box.width<=bounds.x+bounds.width&&box.y+box.height<=bounds.y+bounds.height);
});

test('real axial edits displace downstream components and registered planes on the canvas',()=>{
  const elements=[{uid:'spacer',length_mm:100},{uid:'optic',length_mm:8},{uid:'receiver',length_mm:12}];
  const old=chainPathGeometry(elements);
  const moved=chainPathGeometry([{...elements[0],length_mm:150},...elements.slice(1)]);
  assert.equal(moved[1].x-old[1].x,40);
  assert.equal(moved[2].x-old[2].x,40);
  assert.equal(chainPlaneX(moved,{target_uid:'receiver',depth_mm:12})-chainPlaneX(old,{target_uid:'receiver',depth_mm:12}),40);
  assert.equal(chainPlaneX(moved,{position_reference:'fixed_z',z_mm:50}),chainPlaneX(old,{position_reference:'fixed_z',z_mm:50}));
});

test('a physical-only overview follows the connected source to receiver direction',()=>{
  const boxes=chainBoxes({nodes:[layout('receiver'),layout('emitter')],edges:[],
    physical_links:[{from:{node:'emitter',plane_uid:'plane'},to:{node:'receiver',plane_uid:'plane'}}]});
  assert.ok(boxes[0].x>boxes[1].x+boxes[1].width);
});

test('the physical overview shows declared data transfers without inventing a spatial registration',()=>{
  const optical={nodes:[layout('a'),layout('b'),{...study('source'),section:'a'},{...study('readout'),section:'b'}],
    edges:[{from_node:'source',from_port:'waveform',to_node:'readout',to_input:'waveform'}]};
  assert.deepEqual(interLayoutTransfers(optical),[{from_node:'a',to_node:'b',ports:optical.edges}]);
  assert.deepEqual(interLayoutTransfers({...optical,physical_links:[{from:{node:'a'},to:{node:'b'}}]}),[]);
});

test('pointer-anchored zoom preserves the same world point and viewport aspect ratio',()=>{
  const bounds={x:0,y:0,width:2400,height:1200},size={width:960,height:480};
  const before=chainCamera(bounds,size,{x:1200,y:600,scale:1}),px=.23,py=.68;
  const point={x:before.x+before.width*px,y:before.y+before.height*py};
  const after=chainCamera(bounds,size,zoomChainCamera(before,1.7,point));
  assert.ok(Math.abs(after.x+after.width*px-point.x)<1e-9);assert.ok(Math.abs(after.y+after.height*py-point.y)<1e-9);
  assert.equal(after.width/after.height,size.width/size.height);assert.equal(after.scale,1.7);
});

test('camera bounds large and degenerate zoom requests; 1:1 remains an explicit scale',()=>{
  const bounds={x:-100,y:-100,width:200,height:200},size={width:800,height:400};
  const fitted=chainCamera(bounds,size,null);assert.equal(fitted.scale,2);
  const exact=chainCamera(bounds,size,{x:0,y:0,scale:1});assert.equal(exact.width,800);assert.equal(exact.height,400);
  assert.equal(zoomChainCamera(exact,1e100).scale,5);assert.ok(zoomChainCamera(exact,1e-100).scale>0);
  const moved=chainCamera(bounds,size,{x:1e20,y:-1e20,scale:1});
  assert.ok(moved.x<bounds.x+bounds.width);assert.ok(moved.y+moved.height>bounds.y);
});

test('import guard permits omitted default study inputs and rejects malformed layout arrays',()=>{
  assert.equal(graphRecord(graph),true);
  assert.equal(graphRecord({...graph,nodes:[{uid:'s',kind:'study',label:'S',method:'fit'}]}),true);
  assert.equal(graphRecord({...graph,nodes:[{...layout('s'),project:{system:{elements:'bad'}}}]}),false);
  assert.equal(graphRecord({...graph,nodes:[{...study('s'),inputs:[]}]}),false);
  assert.equal(graphRecord({...graph,edges:[null]}),false);
  assert.equal(graphRecord({...graph,physical_links:[{from:null,to:{}}]}),false);
  assert.equal(graphRecord({...graph,nodes:[{...layout('s'),project:{system:{elements:[null]}}}]}),false);
  assert.equal(graphRecord({...graph,nodes:[{...layout('s'),project:{system:{elements:[]},incident_paths:{}}}]}),false);
  assert.equal(graphRecord({...graph,nodes:[{...layout('s'),project:{system:{elements:[]},observation_planes:[null]}}]}),false);
});

test('default startup follows the newest active system instead of a clean cached historical head',()=>{
  const recovered={graph:{...graph,nodes:[...graph.nodes]},baseline:graph,head:64};
  const history=[{id:135,superseded:true},{id:134,superseded:false},{id:64,superseded:false},{id:2,superseded:true}];
  assert.deepEqual(chooseChainOpening(recovered,null,history),{restore:false,dirty:false,pendingId:null,readId:134});
  assert.deepEqual(chooseChainOpening(recovered,2,history),{restore:false,dirty:false,pendingId:null,readId:2});
  assert.deepEqual(chooseChainOpening(recovered,null,undefined),{restore:true,dirty:false,pendingId:null,readId:64});
});

test('explicit revision requests keep local geometry edits and unapplied fields available for conflict handling',()=>{
  const history=[{id:134,superseded:false},{id:64,superseded:false}];
  const edited={graph:{...graph,title:'Working draft'},baseline:graph,head:64};
  assert.deepEqual(chooseChainOpening(edited,null,history),{restore:true,dirty:true,pendingId:null,readId:64});
  assert.deepEqual(chooseChainOpening(edited,134,history),{restore:true,dirty:true,pendingId:134,readId:null});
  assert.deepEqual(chooseChainOpening(edited,64,history),{restore:true,dirty:true,pendingId:null,readId:64});
  const pending={graph,baseline:graph,head:64,pendingFields:{geometry:true}};
  assert.deepEqual(chooseChainOpening(pending,134,history),{restore:true,dirty:true,pendingId:134,readId:null});
});
