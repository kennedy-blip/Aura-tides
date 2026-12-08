// AURA-TIDES · listening rooms — everyone hears what the host plays.
// The Python API carries the room across devices (short polling); a BroadcastChannel mirrors
// the same events between tabs of one browser so following is instant there.
import { writable, get } from 'svelte/store';
import { apiGet, apiPost } from '../api.js';
import { profile, can } from './profile.js';
import { player, engine, playTrack, pause, resume, seek, addToQueue } from './player.js';
import { showToast } from './ui.js';

export const room = writable(null);

const POLL_MS = 1500;
let pollTimer = null;
let channel = null;
let applyingUntil = 0;
let prev = null;
let seen = new Set();

/** One member per tab (the device id alone would merge two tabs of the same browser). */
function tabId() {
	try {
		let id = sessionStorage.getItem('aura-tab');
		if (!id) {
			id = Math.random().toString(36).slice(2, 8);
			sessionStorage.setItem('aura-tab', id);
		}
		return id;
	} catch {
		return 'tab';
	}
}
const me = () => `${get(profile).deviceId || 'local'}:${tabId()}`;
/** This tab's member id inside a room (device id + per-tab suffix). */
export const memberId = () => me();
const myName = () => get(profile).displayName || 'Listener';

export const isHost = () => {
	const r = get(room);
	return Boolean(r && r.hostId === me());
};

function setRoom(data) {
	room.update((r) => (r ? { ...r, ...data } : { chat: [], ...data }));
}

function enter(data) {
	leaveChannel();
	room.set({ chat: [], ...data });
	seen = new Set();
	if (typeof BroadcastChannel !== 'undefined') {
		channel = new BroadcastChannel(`aura-room-${data.code}`);
		channel.onmessage = (e) => applyRemote(e.data);
	}
	if (pollTimer) clearInterval(pollTimer);
	pollTimer = setInterval(poll, POLL_MS);
	if (data.state && data.state.trackId) followState(data.state);
}

function leaveChannel() {
	if (pollTimer) clearInterval(pollTimer);
	pollTimer = null;
	if (channel) channel.close();
	channel = null;
}

async function poll() {
	const r = get(room);
	if (!r || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) return;
	const res = await apiGet(`/rooms/${r.code}?since=${r.seq}`);
	if (!res.ok || !get(room)) return; // API unreachable: the tab channel keeps working
	setRoom(res.data.room);
	for (const ev of res.data.events) applyRemote(ev);
}

async function send(type, payload) {
	const r = get(room);
	if (!r) return;
	channel?.postMessage({ type, payload, memberId: me(), id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, ts: Date.now() });
	const res = await apiPost(`/rooms/${r.code}/events`, { memberId: me(), type, payload });
	if (res.ok && res.data && res.data.room && get(room)) setRoom(res.data.room);
}

/** Jump to what the host is playing right now. */
export function followState(state) {
	if (!state || !state.trackId) return;
	const p = get(player);
	const r = get(room);
	applyingUntil = Date.now() + 700;
	if (p.trackId === state.trackId && engine.current) {
		if (Math.abs(engine.position - (state.position || 0)) > 0.75) seek(state.position || 0);
		if (state.isPlaying && !p.isPlaying) resume();
		if (!state.isPlaying && p.isPlaying) pause();
	} else {
		playTrack(state.trackId, {
			queue: state.queue && state.queue.length ? state.queue : [state.trackId],
			context: { kind: 'room', id: r.code, title: r.name },
			offset: state.position || 0
		});
	}
}

function applyRemote(ev) {
	const r = get(room);
	if (!r || !ev || ev.memberId === me()) return;
	const key = ev.seq ? `seq:${ev.seq}` : `tab:${ev.id}`;
	if (seen.has(key)) return;
	seen.add(key);
	if (ev.type === 'chat') {
		room.update((x) => ({ ...x, chat: [...(x.chat || []), { name: (r.members[ev.memberId] || {}).name || 'Listener', text: ev.payload.text, ts: ev.ts || Date.now() }].slice(-60) }));
		return;
	}
	if (ev.type === 'join' || ev.type === 'leave') return; // the member list comes with the room snapshot
	if (ev.type === 'play') followState({ trackId: ev.payload.trackId, position: ev.payload.position || 0, isPlaying: true, queue: ev.payload.queue || r.state.queue });
	else if (ev.type === 'pause') {
		if (get(player).isPlaying) pause();
	} else if (ev.type === 'seek') seek(ev.payload.position || 0);
	else if (ev.type === 'queue') {
		const have = get(player).queue;
		const add = (ev.payload.add ? [ev.payload.add] : ev.payload.queue || []).filter((id) => !have.includes(id));
		if (add.length) {
			applyingUntil = Date.now() + 700;
			player.update((s) => ({ ...s, queue: [...s.queue, ...add], baseQueue: [...s.baseQueue, ...add] }));
		}
	}
}

// The host's own transport is the room's transport.
player.subscribe((p) => {
	const r = get(room);
	if (!r || !prev || r.hostId !== me() || Date.now() < applyingUntil) {
		prev = p;
		return;
	}
	if (p.trackId !== prev.trackId || p.isPlaying !== prev.isPlaying) {
		if (p.trackId) send(p.isPlaying ? 'play' : 'pause', { trackId: p.trackId, position: engine.position, queue: p.queue });
	} else if (p.queue.join(',') !== prev.queue.join(',')) {
		send('queue', { queue: p.queue });
	} else if (Math.abs(p.position - prev.position) > 1.5) {
		send('seek', { position: p.position });
	}
	prev = p;
});

/** The API's own message when it has one ("room is full"), otherwise the caller's fallback. */
function failure(res, fallback) {
	const msg = res && res.data && res.data.error;
	return msg ? msg.charAt(0).toUpperCase() + msg.slice(1) : fallback;
}

export async function createRoom(name) {
	if (!can('room.host')) {
		showToast('Hosting a room is a Pro feature');
		return null;
	}
	const res = await apiPost('/rooms', { name: String(name || 'Listening room').slice(0, 60), memberId: me(), memberName: myName() });
	if (!res.ok) {
		showToast(failure(res, 'The room service is unreachable right now'));
		return null;
	}
	enter(res.data.room);
	return res.data.room;
}

export async function joinRoom(code) {
	const clean = String(code || '').trim().toUpperCase();
	if (!clean) return null;
	const res = await apiPost('/rooms/join', { code: clean, memberId: me(), memberName: myName() });
	if (!res.ok) {
		showToast(res.status === 404 ? `No room with code ${clean}` : failure(res, 'The room service is unreachable right now'));
		return null;
	}
	enter(res.data.room);
	return res.data.room;
}

export function leaveRoom() {
	const r = get(room);
	if (!r) return;
	channel?.postMessage({ type: 'leave', memberId: me(), id: String(Date.now()), ts: Date.now() });
	leaveChannel();
	room.set(null);
	apiPost(`/rooms/${r.code}/events`, { memberId: me(), type: 'leave', payload: {} }).catch(() => {});
}

export function sendChat(text) {
	const t = String(text || '').trim().slice(0, 280);
	const r = get(room);
	if (!t || !r) return;
	room.update((x) => ({ ...x, chat: [...(x.chat || []), { name: myName(), text: t, ts: Date.now(), mine: true }].slice(-60) }));
	send('chat', { text: t });
}

/** Guests suggest a track; the host's queue is what everyone hears. */
export function addTrackToRoom(trackId) {
	const r = get(room);
	if (!r) return;
	if (r.hostId === me()) {
		if (get(player).queue.includes(trackId)) showToast('Already in the queue');
		else addToQueue(trackId);
	} else {
		send('queue', { add: trackId });
		showToast('Added to the room queue');
	}
}
