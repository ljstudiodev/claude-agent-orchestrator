import { state } from '/state.js';

const scroller = document.getElementById('panel');

const nearBottom = (px) => scroller.clientHeight + scroller.scrollTop >= scroller.scrollHeight - px;

export const scrollToBottom = () => {
  scroller.scrollTop = scroller.scrollHeight;
};

scroller.addEventListener(
  'scroll',
  () => {
    const { view } = state;
    if (view?.chat) view.chat.following = nearBottom(60);
    if (view?.log) {
      state.followLive = nearBottom(40);
      view.follow.hidden = state.followLive;
    }
  },
  { passive: true },
);
