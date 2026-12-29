import React, {useLayoutEffect, useRef, useState} from 'react';
import {useUiText} from '../../LanguageContext';
import {useTheme} from '../../ThemeContext';
import {createViewer} from './viewer';
import {downloadBlob} from '../downloadFile';
import './LabTable.css';

const icons = {
  fit:'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m4-3 5-3 5 3-5 3z',
  top:'M3 5h18v14H3zM7 9h.1m4.9 0h.1m4.9 0h.1m-10 6h.1m4.9 0h.1m4.9 0h.1',
  side:'M3 18h18M8 18v-5m8 5v-5M6 5h4v8H6zm8 0h4v8h-4zM3 9h18',
  in:'M5 12h14M12 5v14',out:'M5 12h14',
  photo:'M3 7h4l2-3h6l2 3h4v13H3zM16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  beams:'M2 12Q12 -3 22 12 12 27 2 12zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
};

export default function LabTable({scene,previewNote,selectedKey,onSelect,beginSlide,onFailure}){
  const ui=useUiText();
  const {theme}=useTheme();
  const host=useRef(null), tooltip=useRef(null), viewer=useRef(null), callbacks=useRef(null);
  const [hidden,setHidden]=useState(false);
  const [failedExport,setFailedExport]=useState(false);
  const description=ui('三维实验台。拖动空白处旋转，拖动可调器件沿光路移动，Shift 拖动平移，滚轮缩放。方向键、加减号和 Home 键控制视角。',
    'Optical table. Drag empty space to orbit, adjustable optics to slide, Shift-drag to pan, scroll to zoom. Use arrows, plus, minus and Home for the camera.');

  useLayoutEffect(()=>{
    callbacks.current={onSelect,beginSlide,onFailure,description,release:ui('Esc 取消','Esc to cancel'),
      readonly:ui('位置受约束，点选查看','Constrained position · Select for details'),
      locked:ui('折叠镜 · 在属性中调整','Fold mirror · Edit in properties'),
      edgeOn:ui('切换到俯视后拖动','Use top view to drag')};
  });
  useLayoutEffect(()=>{
    try{
      const app=createViewer(host.current,tooltip.current,theme==='light',callbacks);
      viewer.current=app;
      if(hidden)app.command('beams');
      return ()=>{viewer.current=null;app.dispose();};
    }catch{callbacks.current.onFailure?.();}
  },[theme]);
  useLayoutEffect(()=>{
    try{viewer.current?.update(scene,selectedKey);}
    catch{callbacks.current.onFailure?.();}
  },[scene,selectedKey,theme,description]);

  const controls=[
    ['fit',ui('恢复斜视全景','Reset camera')],
    ['top',ui('俯视','Top view')],
    ['side',ui('侧视','Side view')],
    ['in',ui('放大','Zoom in')],
    ['out',ui('缩小','Zoom out')],
    ['beams',hidden?ui('显示光束','Show beams'):ui('隐藏光束','Hide beams')],
    ['photo',ui('导出当前三维视角为 PNG','Export current 3D view as PNG')],
  ];
  function exportTable(){
    setFailedExport(false);
    try{
      const image=viewer.current.snapshot();
      const ctx=image.getContext('2d');
      const guide=!hidden&&scene.showGuide&&scene.beams.length;
      const note=[scene.folded?ui('平面折叠','Folded'):ui('展开','Unfolded'),
        hidden?ui('已隐藏光束','Beams hidden'):!scene.beams.length?ui('无光束数据','No beam data'):
          guide?ui('T 辅助包络','T guide')+' ×'+Number(scene.magnification.toPrecision(3)):ui('仅等比层','True scale'),
        previewNote,ui('支架示意','Illustrative mounts')].filter(Boolean).join(' · ');
      ctx.fillStyle=theme==='light'?'#48463d':'#cbcbc9';
      ctx.font=Math.max(12,Math.round(12*image.width/host.current.clientWidth))+'px system-ui';
      ctx.fillText('BeamWeft    '+note,14,image.height-12,image.width-28);
      image.toBlob(blob=>{
        if(blob)downloadBlob('BeamWeft-3D-'+Date.now()+'.png',blob);
        else setFailedExport(true);
      },'image/png');
    }catch{setFailedExport(true);}
  }
  function run(name){
    if(name==='photo')return exportTable();
    const state=viewer.current?.command(name);
    if(name==='beams')setHidden(Boolean(state));
  }
  return <div className="bw-table" data-light={theme==='light'}>
    <div className="bw-table-canvas" ref={host}/>
    <div className="bw-table-label" hidden ref={tooltip} aria-hidden="true"><span/><b/></div>
    <div className="bw-table-camera" role="group" aria-label={ui('实验台视角','Table camera')}>
      {controls.map(([name,title])=><button key={name} type="button" title={title} aria-label={title}
        disabled={name==='photo'&&scene.stale}
        onClick={()=>run(name)} aria-pressed={name==='beams'?!hidden:undefined}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d={icons[name]}/>
          {name==='beams'&&hidden&&<path d="M3 3l18 18"/>}
        </svg>
      </button>)}
    </div>
    {previewNote?<div className="bw-table-help" role="status">{previewNote}</div>:scene.stale?<div className="bw-table-help" role="status">
      {!hidden&&scene.beams.length?ui('复算中 · 淡色为上次光束','Updating · Previous beam shown faintly'):ui('正在复算光束…','Recalculating beam…')}
    </div>:failedExport?<div className="bw-table-help" role="alert">{ui('未能保存视图，请松开器件后重试。','Release the optic and retry export.')}</div>:<div className="bw-table-help" aria-hidden="true">
      {ui('拖动空白处旋转　Shift + 拖动平移　滚轮缩放','Drag empty space to orbit　Shift + drag to pan　Scroll to zoom')}
    </div>}
  </div>;
}

