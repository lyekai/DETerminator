// Turn timer shared by solo and online modes.
let online = null, wrong = 0, deadline = 0, offset = 0;
let db, uid, roomRef, pending = false;
let joining = false, heartbeat = null;
const LEASE_MS = 90000;
const HEARTBEAT_MS = 15000;
function livePlayer(p, time) {
    return typeof p?.lastSeen === 'number' && p.lastSeen > time - LEASE_MS;
}
function pruneWaiting(s, time) {
    if (!s || s.status !== 'waiting') return s;
    for (const [id, p] of Object.entries(s.players || {})) {
        if (!livePlayer(p, time)) delete s.players[id];
    }
    const ids = Object.keys(s.players || {});
    if (!ids.length) return null;
    if (!s.players[s.host]) s.host = ids[0];
    return s;
}
function stopHeartbeat() { clearInterval(heartbeat); heartbeat = null; }
function startHeartbeat() {
    stopHeartbeat();
    heartbeat = setInterval(() => {
        if (!online || online.state?.status !== 'waiting' || !roomRef) return;
        const ref = roomRef;
        ref.transaction(s => {
            if (!s || s.status !== 'waiting' || !s.players?.[uid]) return;
            s.players[uid].lastSeen = now();
            return pruneWaiting(s, now());
        }, undefined, false).catch(console.warn);
    }, HEARTBEAT_MS);
}
const difficultyNames = ['Easy', 'Hard', 'Expert'];
const now = () => Date.now() + offset;
const esc = s => String(s).replace(/[&<>"']/g, x => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));

function resetClock() {
    wrong = 0;
    deadline = Date.now() + 45000;
}

function soloPenalty(reason) {
    if (!running || turn !== 0 || online) return;
    closeDialog();
    draw(0, 1);
    message = reason + ' — draw one card';
    advance(next(0));
}

setInterval(() => {
    if (online && online.state?.status === 'playing') {
        const s = online.state;
        const left = Math.max(0, Math.ceil((s.deadline - now()) / 1000));
        $('clock').textContent = `${left} s`;
        if (!left && !pending) onlineMove({kind:'timeout'});
    } else if (!online && running && turn === 0) {
        const left = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
        $('clock').textContent = `${left} s · ${3-wrong} attempts left`;
        if (!left) soloPenalty('Time is up');
    } else $('clock').textContent = '';
}, 250);

async function connectFirebase() {
    if (db && uid) return;
    if (!firebase.apps.length) firebase.initializeApp(firebaseConfig);
    await firebase.auth().setPersistence(firebase.auth.Auth.Persistence.LOCAL);
    await new Promise((resolve, reject) => {
        const off = firebase.auth().onAuthStateChanged(() => { off(); resolve(); }, reject);
    });
    if (!firebase.auth().currentUser) await firebase.auth().signInAnonymously();
    uid = firebase.auth().currentUser.uid;
    db = firebase.database();
    db.ref('.info/serverTimeOffset').on('value', snap => offset = snap.val() || 0);
}

// Online-only styles; solo mode is unaffected.
const onlineStyle = document.createElement('style');
onlineStyle.textContent = `
.online-levels {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:12px 0 18px}
.online-level {min-width:0;padding:14px 4px;border:1px solid #41617c;border-radius:12px;background:#0b1728;color:#c8d9ed;cursor:pointer;font:inherit;transition:.2s}
.online-level strong,.online-level small {display:block}.online-level small {font-size:11px;margin-top:6px;color:#a9bdd2}
.online-level[aria-pressed=true] {border-color:#67e8f9;background:#17394c;box-shadow:0 0 15px #22d3ee33;color:white}
.online-level:focus-visible,.online-colors button:focus-visible {outline:2px solid white;outline-offset:3px}
.online-colors {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:18px 0}
.online-colors button {padding:18px 8px;border:2px solid #ffffff88;border-radius:12px;color:white;font:inherit;font-weight:bold;cursor:pointer;text-shadow:0 1px 4px #000;background:var(--swatch)}
.online-colors button:disabled {opacity:.5;cursor:wait}
#onlineToast {position:fixed;bottom:24px;left:50%;transform:translateX(-50%);width:max-content;max-width:90vw;padding:12px 20px;background:#13253b;border:1px solid #67c9e4;border-radius:12px;color:white;z-index:100;box-shadow:0 8px 30px #0008;text-align:center;pointer-events:none}
#onlineError,#onlineColorFeedback {color:#ffb9a7;min-height:1.5em;overflow-wrap:anywhere}
`;
document.head.append(onlineStyle);
let onlineToastTimer;
function onlineNotice(message) {
    const target = $('onlineColorFeedback') || $('feedback') || $('onlineError');
    if (modal && target) { target.textContent = message; return; }
    let toast = $('onlineToast');
    if (!toast) { toast = document.createElement('div'); toast.id='onlineToast'; toast.setAttribute('role','status'); document.body.append(toast); }
    toast.textContent = message;
    clearTimeout(onlineToastTimer);
    onlineToastTimer = setTimeout(() => toast.remove(), 4200);
}
function onlineSetLevel(l) {
    $('onlineLevel').value = String(l);
    document.querySelectorAll('.online-level').forEach((el,i)=>el.setAttribute('aria-pressed',String(i===l)));
}
function onlineLobby() {
    openDialog(`<div class="eyebrow">ONLINE ARENA</div><h2>Online Match</h2><p>Enter a nickname and select a difficulty.</p>
        <input id="playerName" maxlength="16" placeholder="Name or nickname">
        <input type="hidden" id="onlineLevel" value="0">
        <div class="online-levels" role="group" aria-label="Select Difficulty">${difficultyNames.map((n,i)=>`<button type="button" class="online-level" aria-pressed="${i===0}" onclick="onlineSetLevel(${i})"><strong>${n}</strong><small>${['2×2 / 3×3','3×3 simplification','3×3 / 4×4'][i]}</small></button>`).join('')}</div>
        <input id="roomCode" maxlength="6" inputmode="numeric" placeholder="6-digit room code (optional)">
        <p id="onlineError" role="status"></p><button class="btn primary" onclick="joinOnline('match')">Quick Match</button>
        <button class="btn" onclick="joinOnline('create')">Create Room</button>
        <button class="btn" onclick="joinOnline('join')">Join Room</button>
        <button class="btn" onclick="closeDialog()">Back</button>`);
}

async function joinOnline(mode) {
    if (pending || joining || online) return;
    const player = $('playerName').value.trim();
    const l = Number($('onlineLevel').value);
    let code = $('roomCode').value.trim();
    if (!player) return $('onlineError').textContent = 'Enter your name.';
    joining = true;
    pending = true;
    const controls = [...document.querySelectorAll('#overlay button, #overlay input')];
    controls.forEach(el => el.disabled = true);
    $('onlineError').textContent = 'Connecting… Please wait.';
    try {
        await connectFirebase();
        const pool = db.ref('rooms_en/' + l);
        // Keep the room listener active until the transaction completes to avoid an initially null cache.
        async function tryJoin(code) {
            const ref = pool.child(code);
            const listener = () => {};
            ref.on('value', listener);
            try {
                const snapshot = await ref.get();
                if (!snapshot.exists()) return false;
                const result = await ref.transaction(state => {
                    if (!state) return;
                    if (state.status !== 'waiting') return;
                    const time = now();
                    state = pruneWaiting(state, time);
                    if (!state) return {status:'waiting', host:uid, players:{[uid]:{name:player,lastSeen:time}}, revision:0};
                    if (Object.keys(state.players || {}).length >= 4 && !state.players[uid]) return;
                    state.players[uid] = {name: player, lastSeen:time};
                    return state;
                }, undefined, false);
                return result.committed && result.snapshot.child('players').child(uid).exists();
            } finally {
                ref.off('value', listener);
            }
        }

        async function createRoom() {
            for (let attempt = 0; attempt < 10; attempt++) {
                const candidate = String(100000 + rand(900000));
                const result = await pool.child(candidate).transaction(state => {
                    if (state) return;
                    return {status: 'waiting', host: uid, players: {[uid]: {name: player, lastSeen:now()}}, revision: 0};
                }, undefined, false);
                if (result.committed) return candidate;
            }
            throw Error('Could not create a room. Please try again.');
        }

        if (mode === 'match') {
            const snapshot = await pool.orderByChild('status').equalTo('waiting').limitToFirst(30).get();
            code = '';
            for (const [candidate, state] of Object.entries(snapshot.val() || {})) {
                if (Object.entries(state.players || {}).filter(([id,p]) => livePlayer(p,now()) && id!==uid).length >= 4) continue;
                if (await tryJoin(candidate)) {
                    code = candidate;
                    break;
                }
            }
            if (!code) code = await createRoom();
        } else if (mode === 'create') {
            code = await createRoom();
        } else {
            if (!/^\d{6}$/.test(code)) throw Error('Enter a six-digit room code.');
            if (!await tryJoin(code)) throw Error('Room not found, full, or already started. Make sure both players select the same difficulty.');
        }
        online = {l, code, state:null};
        roomRef = pool.child(code);
        roomRef.on('value', receiveRoom, e => onlineNotice(e.message));
        startHeartbeat();
    } catch (e) {
        console.error('Firebase join:', e);
        if ($('onlineError')) $('onlineError').textContent = (e.code ? e.code + ': ' : '') + e.message;
    }
    finally { pending = false; joining = false; controls.forEach(el => el.disabled = false); }
}

function receiveRoom(snap) {
    if (!online) return;
    const s = snap.val();
    if (!s || !s.players?.[uid]) return onlineExit();
    const previous = online.state;
    online.state = s;
    if (s.status === 'waiting') {
        const ids = Object.keys(s.players).filter(id => livePlayer(s.players[id],now()));
        openDialog(`<h2>Room ${online.code}</h2><p>${difficultyNames[online.l]} · ${ids.length}/4 players</p>
            ${ids.map(id => `<p>${esc(s.players[id].name)} ${id===s.host?'(Host)':''}</p>`).join('')}
            ${s.host===uid?`<button class="btn primary" ${ids.length<2?'disabled':''} onclick="startOnline()">Start Match</button>`:'<p>Waiting for the host</p>'}
            <button class="btn" onclick="onlineLeave()">Leave Room</button>`);
        return;
    }
    stopHeartbeat();
    if (s.status === 'ended') {
        running = false;
        openDialog(`<h2>Match complete</h2>${(s.ranks||[]).map((id,i)=>`<p>Rank ${i+1}: ${esc(s.players[id].name)}</p>`).join('')}<button class="btn" onclick="onlineExit()">Main Menu</button>`);
        return;
    }
    if (!previous || previous.status !== 'playing' || previous.turnNo !== s.turnNo) {
        modal = false;
        $('overlay').classList.add('hidden');
        selected = null;
    }
    running = true;
    show('game');
    renderOnline();
    if (previous?.status === 'playing' && previous.turnNo !== s.turnNo && previous.current !== uid && previous.discard.at(-1).id !== s.discard.at(-1).id) {
        const seat = s.order.filter(id => id !== uid).indexOf(previous.current) + 1;
        if (seat > 0) flyCard(seat, s.discard.at(-1)).catch(console.warn);
    }
}

async function startOnline() {
    if (pending) return;
    const cards = makeDeck(online.l);
    pending = true;
    try {
        await roomRef.transaction(s => {
            if (!s || s.status !== 'waiting' || s.host !== uid) return;
            s = pruneWaiting(s,now());
            if (!s || s.host !== uid) return;
            const ids = Object.keys(s.players);
            if (ids.length < 2 || ids.length > 4) return;
            const d = cards.slice();
            s.order = ids;
            s.hands = Object.fromEntries(ids.map(id => [id, d.splice(0,7)]));
            s.discard = [d.splice(d.findIndex(c=>c.type==='num'),1)[0]];
            s.deck = d;
            s.color = s.discard[0].c;
            s.current = ids[0];
            s.dir = 1;
            s.turnNo = 1;
            s.wrong = 0;
            s.deadline = now()+45000;
            s.status = 'playing';
            s.message = 'Match started';
            return s;
        });
    } catch(e) { onlineNotice(e.message); } finally { pending=false; }
}

// Process the entire turn in a Firebase transaction; turnNo prevents duplicate penalties.
function onlineLegal(s,c,id) {
    const t = s.discard.at(-1);
    return c.type==='draw4' ? !(s.hands[id]||[]).some(x=>x.c===s.color) : c.c<0 || c.c===s.color || (c.type==='num' && t.type==='num' && c.v===t.v) || (c.type!=='num' && c.type===t.type);
}

function onlineDraw(s,id,n) {
    s.deck ||= [];
    s.hands ||= {};
    s.hands[id] ||= [];
    for(let i=0;i<n;i++) {
        if(!s.deck.length && s.discard.length>1) {
            const t=s.discard.pop();
            s.deck=shuffle(s.discard);
            s.discard=[t];
        }
        if(s.deck.length) s.hands[id].push(s.deck.pop());
    }
}

function onlineNext(s,id) {
    let i=s.order.indexOf(id);
    do { i=(i+s.dir+s.order.length)%s.order.length; } while((s.ranks||[]).includes(s.order[i]));
    return s.order[i];
}

function reduceMove(s, action, actor, expected, time) {
    if(!s || s.status!=='playing' || s.turnNo!==expected || !s.players[actor]) return;
    const p=s.current;
    if(action.kind!=='timeout' && p!==actor) return;
    if(action.kind==='timeout' && time<s.deadline) return;
    let q;
    if(time>=s.deadline || action.kind==='pass') {
        onlineDraw(s,p,1);
        s.message=s.players[p].name+(time>=s.deadline?' runs out of time':' passes')+' — draw one card';
        q=onlineNext(s,p);
    } else if(action.kind==='play') {
        const c=(s.hands[p]||[]).find(x=>x.id===action.id);
        if(!c) return;
        if(c.type==='num' && action.answer!==c.v) {
            s.wrong=(s.wrong||0)+1;
            if(s.wrong<3) return s;
            onlineDraw(s,p,1);
            s.message=s.players[p].name+' made three mistakes and drew one card';
            q=onlineNext(s,p);
        } else {
            if(!onlineLegal(s,c,p) || c.c<0 && ![0,1,2,3].includes(action.color)) return;
            s.hands[p]=s.hands[p].filter(x=>x.id!==c.id);
            s.discard.push(c);
            s.color=c.c<0?action.color:c.c;
            s.message=s.players[p].name+' plays '+(c.type==='num'?c.v:cn[c.type]);
            if(c.c<0) s.message+=', chooses '+names[s.color]+' ';
            if(s.hands[p].length===1) s.message+=' · DET!';
            s.ranks ||= [];
            if(!s.hands[p].length) s.ranks.push(p);
            if(s.ranks.length>=s.order.length-1) {
                s.ranks.push(s.order.find(id=>!s.ranks.includes(id)));
                s.status='ended';
                return s;
            }
            if(c.type==='reverse') s.dir*=-1;
            q=onlineNext(s,p);
            if(c.type==='draw2'||c.type==='draw4') { const n=c.type==='draw2'?2:4; onlineDraw(s,q,n); s.message+=', '+s.players[q].name+' draws '+n+' cards'; q=onlineNext(s,q); }
            else if(c.type==='skip'||c.type==='reverse'&&s.order.length-s.ranks.length===2) q=onlineNext(s,q);
        }
    } else return;
    s.current=q;
    s.turnNo++;
    s.wrong=0;
    s.deadline=time+45000;
    return s;
}

async function onlineMove(action) {
    if(pending || !online?.state || online.state.status!=='playing') return;
    const expected=online.state.turnNo;
    pending=true;
    try {
        const r=await roomRef.transaction(s=>reduceMove(s,action,uid,expected,now()),undefined,false);
        if(action.kind==='play') {
            if(!r.committed) onlineNotice('Move rejected: the turn changed or the card is not legal.');
            else if(r.snapshot.val()?.turnNo===expected && r.snapshot.val()?.status==='playing') onlineNotice(`Incorrect answer. Attempts left: ${3-r.snapshot.val().wrong}`);
        }
    } catch(e) { console.error(e); if(action.kind!=='timeout') onlineNotice(e.message); }
    finally { pending=false; }
}

function renderOnline() {
    const s=online.state;
    if(s.status!=='playing') return;
    turn=s.current===uid?0:1;
    const others=s.order.filter(id=>id!==uid);
    for(let i=1;i<=3;i++) {
        const el=$('bot'+i), id=others[i-1];
        el.style.visibility=id?'visible':'hidden';
        if(!id) continue;
        el.classList.toggle('active',s.current===id);
        const n=(s.hands[id]||[]).length;
        el.innerHTML=`<span class="avatar">${esc(s.players[id].name.slice(0,1))}</span><div>${esc(s.players[id].name)}</div><div class="backs">${'<span class="mini"></span>'.repeat(Math.min(n,9))}</div><span class="muted">${(s.ranks||[]).includes(id)?'Rank '+(s.ranks.indexOf(id)+1):n+' cards'}</span>`;
    }
    const t=s.discard.at(-1);
    $('discard').innerHTML=card(t);
    $('match').innerHTML=`<span class="dot" style="background:${colors[s.color]}"></span>${names[s.color]}  ${t.type==='num'?' · Value '+t.v:cn[t.type]}`;
    $('deckCount').textContent='Draw pile '+(s.deck||[]).length;
    $('hand').innerHTML=(s.hands[uid]||[]).map(c=>card(c,true)).join('');
    $('count').textContent=(s.hands[uid]||[]).length+' cards';
    $('direction').textContent=s.dir===1?'Clockwise ↻':'Counterclockwise ↺';
    $('status').textContent=s.current===uid?'Your turn · '+(3-(s.wrong||0))+' attempts left':s.players[s.current].name+' is thinking…';
    $('log').textContent=s.message;
    $('mode').textContent='Online · '+difficultyNames[online.l]+' · '+online.code;
    $('skip').disabled=turn!==0||modal;
}

function onlineChoose(id) {
    if(turn!==0||modal||pending) return;
    const c=(online.state.hands[uid]||[]).find(x=>x.id===id);
    if(!c) return;
    selected=c;
    if(c.type==='num') openDialog(`<h2>Calculate the Determinant</h2>${card(c)}<form onsubmit="event.preventDefault();confirmNum()"><input id="answer" type="number" min="0" max="9" required><p id="feedback"></p><button class="btn primary">Play Card</button><button type="button" class="btn" onclick="closeDialog()">Cancel</button></form>`);
    else if(!onlineLegal(online.state,c,uid)) onlineNotice(c.type==='draw4' ? 'You cannot play +4 while holding a card of the active color.' : 'This action card does not match the active color or symbol.');
    else if(c.c<0) openDialog(`<div class="eyebrow">WILD CARD</div><h2>${c.type==='draw4'?'Wild Draw Four · Choose a Color':'Wild · Choose a Color'}</h2>${card(c)}<div class="online-colors">${colors.map((x,i)=>`<button type="button" style="--swatch:${x}" onclick="onlineChooseColor(${i})">${names[i]} </button>`).join('')}</div><p id="onlineColorFeedback" role="status"></p><button class="btn" onclick="closeDialog()">Cancel</button>`);
    else onlineMove({kind:'play',id:c.id,color:c.c});
}

// Submit color selection directly to the online transaction, bypassing solo wild().
async function onlineChooseColor(color) {
    if (pending || !online || !selected || ![0,1,2,3].includes(color)) return;
    const buttons = [...document.querySelectorAll('.online-colors button')];
    buttons.forEach(b=>b.disabled=true);
    try { await onlineMove({kind:'play',id:selected.id,color}); }
    finally { buttons.forEach(b=>b.disabled=false); }
}

function onlineAnswer() {
    const a=$('answer').value;
    if(!/^[0-9]$/.test(a)) return;
    onlineMove({kind:'play',id:selected.id,answer:Number(a),color:selected.c});
}

function onlineLeave() {
    openDialog(`<h2>Leave the room?</h2><p>Leaving during play will end this match.</p><button class="btn" onclick="onlineConfirmLeave()">Leave</button> <button class="btn primary" onclick="onlineCancelLeave()">Continue</button>`);
}
function onlineCancelLeave() {
    if (online?.state?.status==='waiting') receiveRoom({val:()=>online.state});
    else closeDialog();
}
async function onlineConfirmLeave() {
    try {
        await roomRef.transaction(s=>{
            if(!s||!s.players[uid]) return;
            if(s.status==='playing') { s.status='ended'; return s; }
            if(s.status==='ended') return;
            delete s.players[uid];
            const ids=Object.keys(s.players);
            if(!ids.length) return null;
            if(s.host===uid) s.host=ids[0];
            return s;
        });
    } catch(e) { onlineNotice(e.message); }
    onlineExit();
}

function onlineExit() {
    stopHeartbeat();
    if(roomRef) roomRef.off();
    online=null; roomRef=null; running=false; busy=false;
    for(let i=1;i<=3;i++) $('bot'+i).style.visibility='visible';
    closeDialog(); show('home');
}
