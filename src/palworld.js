/**
 * Palworld REST API Client Module
 * 
 * Simple interface for interacting with the Palworld REST API.
 * 
 * API Documentation: https://tech.palworldgame.com/optimize-game-balance/rest-api
 */
import config from './config/index.js';

// Base URL with trailing slash removed for consistent path construction
const BASE = config.palworld.apiUrl?.replace(/\/$/, '');

function getAuthHeader() {
  return 'Basic ' + Buffer.from(`${config.palworld.username}:${config.palworld.password}`).toString('base64');
}

function url(p) { return `${BASE}${p}`; }

// Every REST call is bounded. Without a timeout a wedged server that accepts the
// TCP connection but never answers stalls each call for minutes, which defeats
// /palkill's "kill immediately if wedged" and every wait budget built on isUp().
const REQUEST_TIMEOUT_MS = 5000;

// /save writes the whole world synchronously before answering, so it gets a
// longer budget than the read-only calls; a timeout here only fails the save
// step (callers escalate or report it), the server keeps saving regardless.
const SAVE_TIMEOUT_MS = 30000;

/**
 * Sends one authenticated REST request. A body makes it a JSON POST; without one
 * it is a GET. POST endpoints may answer with an empty body, which resolves to {}.
 * @param {string} path - Endpoint path, e.g. '/info'
 * @param {{ body?: object, timeoutMs?: number }} [options]
 * @returns {Promise<object>} Parsed JSON response
 */
async function request(path, { body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  const isPost = body !== undefined;
  const response = await fetch(url(path), {
    method: isPost ? 'POST' : 'GET',
    headers: isPost
      ? { 'Content-Type': 'application/json', Authorization: getAuthHeader() }
      : { Authorization: getAuthHeader() },
    body: isPost ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  if (!isPost) return await response.json();
  try {
    return await response.json();
  } catch {
    return {};
  }
}

export async function getInfo() { return request('/info'); }

export async function getPlayers() {
  const data = await request('/players');
  const list = Array.isArray(data) ? data : (data.players || []);
  return list;
}

export async function getMetrics() { return request('/metrics'); }

export async function saveWorld() { return request('/save', { body: {}, timeoutMs: SAVE_TIMEOUT_MS }); }

/** Broadcasts a message to all players in in-game chat. */
export async function announce(message) { return request('/announce', { body: { message } }); }

/** Kicks a player by userid (e.g. steam_7656...); message is shown to the player. */
export async function kickPlayer(userid, message) { return request('/kick', { body: { userid, message } }); }

/** Bans a player by userid (e.g. steam_7656...); message is shown to the player. */
export async function banPlayer(userid, message) { return request('/ban', { body: { userid, message } }); }

/** Lifts the ban on a player by userid (e.g. steam_7656...). */
export async function unbanPlayer(userid) { return request('/unban', { body: { userid } }); }

export async function shutdown(seconds = 0, message = 'Stopping...') {
  return request('/shutdown', { body: { waittime: seconds, message } });
}

export async function isUp() {
  // Any failure - refused, HTTP error or the request timeout - means down.
  try {
    await request('/info');
    return true;
  } catch {
    return false;
  }
}
