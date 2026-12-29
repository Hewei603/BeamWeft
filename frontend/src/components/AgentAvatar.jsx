import React from 'react';
import avatar from '../assets/weft-agent.png';

// The adjacent text supplies the name, including in the toolbar's accessible name.
export default function AgentAvatar({size = 24}) {
  return <img src={avatar} alt="" draggable={false} width={size} height={size}
    style={{flexShrink:0,objectFit:'contain',verticalAlign:'middle'}}/>;
}
