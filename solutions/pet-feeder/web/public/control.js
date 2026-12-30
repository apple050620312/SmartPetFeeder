// 登入、送出指令、等待餵食器回應，以及設定表單。
import { FIELDS, MAX_MEALS, RESULTS, invalid } from './config.js';

const WAIT_MS = 90000;
const hhmm = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const minutes = v => (/^\d\d:\d\d/.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5)) : NaN);
const DONE = {
    feed: n => `已餵食，開閘 ${n} 次`, test: n => `測試完成，開閘 ${n} 次`, refresh: () => '狀態已更新',
    angle: () => '試轉完成，已回到關閉位置', config: () => '設定已套用並保存在餵食器', pause: () => '自動餵食已暫停', resume: () => '自動餵食已恢復',
};

async function send(path, body) {
    let r;
    try {
        r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch { throw Object.assign(new Error('網路連線失敗，請再試一次'), { status: 0 }); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data.error ?? '發生錯誤，請再試一次'), { status: r.status });
    return data;
}

export function createControl({ $, el, refresh }) {
    const form = $('settings');
    let state = null, stale = true, pending = null, busy = false, dirty = false;

    function say(text, wait = false) {
        $('reply').textContent = text;
        $('reply').classList.toggle('wait', wait);
    }

    function buttons() {
        const off = busy || Boolean(pending) || stale;
        for (const id of ['feed', 'test', 'refresh', 'restart', 'force']) $(id).disabled = off;
        $('pause').disabled = off || !state?.config;
        $('pause').textContent = state?.config?.paused ? '恢復自動餵食' : '暫停自動餵食';
        for (const b of form.querySelectorAll('[data-try]')) b.disabled = off;
        $('apply').disabled = off || !(dirty || state?.config?.exact === false);
        $('undo').disabled = !dirty;
        $('add-meal').disabled = $('meals').children.length >= MAX_MEALS;
        for (const b of $('meals').querySelectorAll('button')) b.disabled = $('meals').children.length <= 1;
    }

    async function command(body, kind = body.type) {
        if (busy || pending) return;
        busy = true;
        $('force').hidden = true;
        say('傳送中', true);
        buttons();
        try {
            const { id } = await send('/api/command', body);
            // 重新啟動不會回覆編號，等它重新連線
            if (kind === 'restart') { say('已送出，餵食器約一分鐘後重新連線'); return; }
            pending = { id, kind, until: Date.now() + WAIT_MS };
            say('已送出，等待餵食器回應，通常在 30 秒內', true);
            setTimeout(poll, 2500);
        } catch (e) {
            say(e.message);
            if (e.status === 401) { await refresh(); openLogin(); }
        } finally { busy = false; buttons(); }
    }

    async function poll() {
        if (!pending) return;
        await refresh(true);
        if (pending) setTimeout(poll, 2500);
    }

    function settle() {
        if (!pending) return;
        const { id, kind, until } = pending, r = state.replies.find(x => x.id === id);
        if (r) {
            pending = null;
            if (r.code === 0) say(DONE[kind](r.done));
            else if (kind === 'feed' || kind === 'test') say(r.done ? `只開閘 ${r.done} 次就停止：${RESULTS[r.code]}` : r.code < 4 ? RESULTS[r.code] : `沒有出料：${RESULTS[r.code]}`);
            else say(RESULTS[r.code] ?? '沒有完成');
            $('force').hidden = !(kind === 'feed' && r.code === 3);
            if (r.code === 0 && ['config', 'pause', 'resume'].includes(kind)) dirty = false;
        } else if (Date.now() > until) {
            pending = null;
            say('沒有收到回應。指令可能已經執行，請先看下面的事件紀錄，不要馬上重送');
        }
    }

    function mealRow(m) {
        const li = el('li'), input = el('input'), remove = el('button', '', '移除');
        input.type = 'time'; input.required = true; input.value = hhmm(m);
        input.setAttribute('aria-label', '餵食時間');
        remove.type = 'button';
        remove.addEventListener('click', () => { li.remove(); changed(); });
        li.append(input, remove);
        return li;
    }

    function fill(c) {
        $('meals').replaceChildren(...c.meals.map(mealRow));
        for (const f of FIELDS) {
            const input = form.elements[f.key];
            if (!input) continue;
            if (input.type === 'checkbox') input.checked = c[f.key] === 1;
            else input.value = f.key === 'grams' ? c.grams / 10 : c[f.key];
        }
        dirty = false;
        $('form-error').hidden = true;
        notes();
    }

    function read() {
        const c = { paused: state.config.paused, meals: [...$('meals').querySelectorAll('input')].map(i => minutes(i.value)) };
        for (const f of FIELDS) {
            const input = form.elements[f.key];
            if (!input) continue;
            c[f.key] = input.type === 'checkbox' ? Number(input.checked) : input.value === '' ? NaN : f.key === 'grams' ? Math.round(Number(input.value) * 10) : Number(input.value);
        }
        return c;
    }

    function notes() {
        const c = read(), t = c.meals.filter(Number.isFinite).sort((a, b) => a - b), note = $('meal-note');
        const near = t.length < 2 ? -1 : t.findIndex((m, i) => (i ? m - t[i - 1] : m + 1440 - t.at(-1)) < c.gap);
        note.textContent = near < 0 ? '' : `${hhmm(t[near])} 和前一餐相隔不到 ${c.gap} 分鐘，會被當成重複餵食而跳過`;
        note.classList.toggle('warning', near >= 0);
        $('portion-note').textContent = c.grams > 0 && c.pulses > 0 ? `每餐約 ${Math.round(c.grams * c.pulses / 10)} 公克` : '先按「測試出料」，把碗裡的重量除以開閘次數，填進來就會換算公克';
    }

    function changed() {
        dirty = true;
        $('form-error').hidden = true;
        notes();
        buttons();
    }

    function openLogin() {
        $('login-error').hidden = true;
        $('password').value = '';
        if (!$('login').open) $('login').showModal();
    }

    $('account').addEventListener('click', async () => {
        if (!state?.authed) { openLogin(); return; }
        try { await send('/api/logout', {}); } catch (e) { say(e.message); }
        pending = null; dirty = false; say('');
        refresh();
    });
    $('login-cancel').addEventListener('click', () => $('login').close());
    $('login-form').addEventListener('submit', async e => {
        e.preventDefault();
        const submit = e.submitter ?? e.target.querySelector('[type=submit]');
        submit.disabled = true;
        try {
            await send('/api/login', { password: $('password').value });
            $('login').close();
            await refresh();
            $('control').scrollIntoView({ block: 'start' });
        } catch (err) { $('login-error').textContent = err.message; $('login-error').hidden = false; $('password').select(); }
        submit.disabled = false;
    });

    $('feed').addEventListener('click', () => command({ type: 'feed' }));
    $('force').addEventListener('click', () => command({ type: 'feed', force: true }));
    $('test').addEventListener('click', () => command({ type: 'test' }));
    $('refresh').addEventListener('click', () => command({ type: 'refresh' }));
    $('restart').addEventListener('click', () => { if (confirm('要重新啟動餵食器嗎？約一分鐘後會重新連線。')) command({ type: 'restart' }); });
    $('pause').addEventListener('click', () => {
        const { exact, ...c } = state.config, paused = c.paused ? 0 : 1;
        if (dirty && !confirm('還有沒套用的設定，要放棄修改嗎？')) return;
        command({ type: 'config', config: { ...c, paused } }, paused ? 'pause' : 'resume');
    });
    $('add-meal').addEventListener('click', () => {
        const used = read().meals, m = [720, 1080, 480, 1320, 900].find(x => !used.includes(x));
        $('meals').append(mealRow(m));
        changed();
        $('meals').lastElementChild.querySelector('input').focus();
    });
    for (const b of form.querySelectorAll('[data-try]')) b.addEventListener('click', () => {
        const angle = Number(form.elements[b.dataset.try].value);
        command({ type: 'angle', angle });
    });
    form.addEventListener('input', changed);
    $('undo').addEventListener('click', () => { fill(state.config); buttons(); });
    form.addEventListener('submit', e => {
        e.preventDefault();
        const c = read(), problem = invalid(c);
        $('form-error').textContent = problem;
        $('form-error').hidden = !problem;
        if (!problem) command({ type: 'config', config: c });
    });

    return {
        update(next, isStale) {
            state = next; stale = isStale;
            $('account').textContent = state.authed ? '登出' : '登入';
            $('control').hidden = !state.authed;
            if (!state.authed) { pending = null; buttons(); return; }
            settle();
            form.hidden = !state.config;
            if (state.config && !dirty && !(pending && ['config', 'pause', 'resume'].includes(pending.kind))) {
                if (!form.contains(document.activeElement)) fill(state.config);
            }
            if (!pending && !busy) {
                if (stale) say('餵食器離線，連上網路後才能控制');
                else if (!state.config) say('等待餵食器回報設定，需要先燒錄新版程式');
                else if ($('reply').textContent.startsWith('餵食器離線') || $('reply').textContent.startsWith('等待餵食器回報')) say('');
            }
            if (state.config?.exact === false && !dirty) { $('form-error').textContent = '餵食器上的部分設定無法確認，按「套用設定」就會以這裡為準'; $('form-error').hidden = false; }
            buttons();
        },
    };
}
