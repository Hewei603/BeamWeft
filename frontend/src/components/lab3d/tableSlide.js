import {localId} from '../../api/localId.js';

// A pointer can deliver many more samples than the display can draw. Keep the
// mount under the pointer, but only publish the latest draft each frame. Build
// every candidate from the grab position, so a round trip is exact and newly
// opened air gaps keep one identity for the duration of the gesture.
export function tableSlide(base,origin,transaction,apply,clock=globalThis) {
  const gapUid=localId();
  let frame=null, pending=origin, published=origin, closed=false;
  function publish() {
    frame=null;
    if(closed||pending===published)return;
    published=pending;
    const next=published===origin?base:apply(published,gapUid);
    if(transaction.update(next)===false)closed=true;
  }
  return {
    move(z) {
      if(closed||!Number.isFinite(z)||z===pending)return;
      pending=z;
      if(frame===null)frame=clock.requestAnimationFrame(publish);
    },
    finish() {
      if(frame!==null)clock.cancelAnimationFrame(frame);
      publish();
      if(!closed)transaction.finish();
      closed=true;
    },
    cancel() {
      if(frame!==null)clock.cancelAnimationFrame(frame);
      frame=null;
      if(!closed)transaction.cancel();
      closed=true;
    },
  };
}
