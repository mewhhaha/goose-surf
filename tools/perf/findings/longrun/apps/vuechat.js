// Vue 3: a chat that keeps the last 200 messages.
import { createApp, reactive, nextTick, h } from 'vue/dist/vue.esm-bundler.js';
const say = (i, n) => { let s = ''; for (let k = 0; k < n; k++) s += ['ship', 'the', 'release', 'after', 'review', 'today', 'please', 'thanks'][(i * 7 + k * 3) % 8] + ' '; return s; };
const state = reactive({ list: [], typing: '' });
createApp({ setup: () => ({ state, like: m => m.likes++ }), template: `<div class=chat style="height:500px;overflow:auto"><div v-for="m in state.list" :key="m.id" class=msg :data-id="m.id"><b>{{m.who}}</b> <span :class="{long: m.text.length > 60}">{{m.text}}</span> <button @click="like(m)">{{m.likes}}</button></div></div><p>{{state.typing}}</p>` }).mount('#app');
window.act = async i => { state.list.push({ id: i, who: 'user' + i % 9, text: i + ' ' + say(i, 5 + i % 20), likes: 0 }); if (state.list.length > 200) state.list.shift(); state.typing = 'user' + i + ' is typing'; await nextTick(); const e = document.querySelector('.chat'); e.scrollTop = e.scrollHeight; };
