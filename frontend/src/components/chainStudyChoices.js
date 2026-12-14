import {orderedSelections,networkSelections} from './layoutSelections.js';
import {inputWidget} from '../brand.js';
import {channelChoices} from './studyScientificView.js';

export function chainFieldKind(key,field){
  const widget=inputWidget(field);
  if(widget)return widget;
  if(key==='channel_uid' || key==='channel')return 'channel-uid';
  if(key==='gain_uid')return 'gain-uid';
  if(key.endsWith('plane_uid'))return 'plane-uid';
  if(key.endsWith('path_uid'))return 'path-uid';
  if(key.endsWith('element_uid') || ['crystal_uid','target_uid','output_uid'].includes(key))return 'element-uid';
  return null;
}

export function chainStudyChoices(graph,node,definitions,ports){
  const layouts=graph.nodes.filter(n=>n.kind==='layout');
  const linked=new Set(graph.edges.filter(e=>e.to_node===node.uid && e.from_port==='v1/layout').map(e=>e.from_node));
  const choices={};
  for(const layout of linked.size?layouts.filter(n=>linked.has(n.uid)):layouts){
    const project=layout.project;
    const elements=[...project.system.elements,...(project.incident_paths||[]).flatMap(path=>path.elements||[])];
    const kinds={...orderedSelections(project),...networkSelections(project),
      'element-uid':{choices:elements.map(el=>({value:el.uid,label:el.name}))}};
    for(const [kind,spec] of Object.entries(kinds)){
      const entries=choices[kind]??=[];
      for(const item of spec.choices)if(!entries.some(other=>other.value===item.value))
        entries.push({...item,label:layout.label+' · '+item.label});
    }
  }
  const channels=new Map(),seen=new Set();
  function collect(item){
    if(!item||seen.has(item.uid))return;
    seen.add(item.uid);
    for(const edge of graph.edges.filter(e=>e.to_node===item.uid)){
      const upstream=graph.nodes.find(n=>n.uid===edge.from_node);
      if(definitions[item.uid]?.input_ports?.[edge.to_input]?.quantity!=='laser.power-waveform')continue;
      collect(upstream);
      for(const c of ports[upstream?.uid]?.outputs?.[edge.from_port]?.value?.channels||[])channels.set(c.uid,c);
    }
    const params=item.inputs||{};
    if(Array.isArray(params.waveform?.channels))for(const c of params.waveform.channels)if(c?.uid)channels.set(c.uid,c);
    if(item.uid===node.uid)return;
    for(const layout of layouts){
      const out=layout.stage_output;
      if(out?.node===item.uid && out.channel_uid)channels.set(out.channel_uid,{uid:out.channel_uid,wavelength_nm:out.wavelength_nm});
    }
    const uid=params.channel_uid??definitions[item.uid]?.inputs?.properties?.channel_uid?.default;
    if(uid)channels.set(uid,{uid,wavelength_nm:params.wavelength_nm});
    if(Array.isArray(params.stages))for(const stage of params.stages){
      if(!Array.isArray(stage?.ports))continue;
      for(const c of channelChoices(null,[stage]))if(!channels.has(c.value))channels.set(c.value,{uid:c.value});
    }
    if(Array.isArray(params.ports))for(const uid of params.ports)if(typeof uid==='string'&&!channels.has(uid))channels.set(uid,{uid});
  }
  collect(node);
  const waveform={channels:[...channels.values()]};
  if(channels.size)choices['channel-uid']=waveform.channels.map(c=>({value:c.uid,label:c.uid+(c.wavelength_nm?' · '+c.wavelength_nm+' nm':'')}));
  return {method:node.method,choices,waveform};
}
