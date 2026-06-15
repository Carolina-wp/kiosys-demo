/**
 * KIOSYS — Super Admin
 * superadmin.js
 */

import { supabase as sb } from '../config/supabase.js';

// ─────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────
const SUPERADMIN_EMAIL = 'carol@kiosys.app';

// ─────────────────────────────────────────
// DOM HELPERS
// ─────────────────────────────────────────
const $ = id => document.getElementById(id);

function setMsg(el, text, type = 'success', duration = 4000) {
  el.textContent = text;
  el.className   = `sa-form-msg ${type}`;
  if (duration) setTimeout(() => { el.textContent = ''; el.className = 'sa-form-msg'; }, duration);
}

function toast(text, type = 'success') {
  const t = document.createElement('div');
  t.className = `sa-toast ${type}`;
  t.innerHTML = `<span class="sa-toast-dot"></span>${text}`;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3500);
}

function fmt(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('pt-BR', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit',
  });
}

function daysAgo(iso) {
  if (!iso) return Infinity;
  return Math.floor((Date.now() - new Date(iso)) / 86400000);
}

function todayISO() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

function daysAgoISO(days) {
  return new Date(Date.now() - days * 86400000).toISOString();
}

function badgeStatus(status) {
  const map = {
    active:  '<span class="sa-badge active">ativa</span>',
    blocked: '<span class="sa-badge blocked">bloqueada</span>',
    trial:   '<span class="sa-badge warn">trial</span>',
  };
  return map[status] ?? `<span class="sa-badge">${status}</span>`;
}

// ─────────────────────────────────────────
// EDGE FUNCTION HELPER
// ─────────────────────────────────────────
async function callEdgeFunction(fnName, body) {
  try {
    const { data, error } = await sb.functions.invoke(fnName, { body });
    return { data, error: error?.message ?? null };
  } catch (e) {
    return { data: null, error: e.message };
  }
}

// ─────────────────────────────────────────
// AUTH GUARD
// ─────────────────────────────────────────
(async () => {
  try {
    const { data, error } = await sb.auth.getSession();
    console.log('[SA] session:', data?.session);
    console.log('[SA] error:', error);
    console.log('[SA] email:', data?.session?.user?.email);

    if (error || !data?.session || data.session.user.email !== SUPERADMIN_EMAIL) {
      console.warn('[SA] Sem sessão válida — redirecionando');
      window.location.replace('/index.html');
      return;
    }

    $('saUserEmail').textContent = data.session.user.email;

    const welcomeScreen = $('welcomeScreen');
    const appScreen     = $('appScreen');

    welcomeScreen.style.display = 'block';

    $('welcomeBtn').addEventListener('click', () => {
      welcomeScreen.style.display = 'none';
      appScreen.style.display     = 'flex';
      initApp();
    });

  } catch (e) {
    console.error('[SA] Erro ao verificar sessão:', e);
    window.location.replace('/index.html');
  }
})();

// ─────────────────────────────────────────
// INIT
// ─────────────────────────────────────────
function initApp() {

  // Animações de entrada
  setTimeout(() => {
    document.querySelectorAll('.sa-kpi, .sa-panel').forEach((el, i) => {
      setTimeout(() => el.classList.add('anim-in'), i * 60);
    });
  }, 100);

  // ── Foto de perfil (localStorage) ────────
  const avatarEl   = $('saAvatar');
  const avatarEdit = document.querySelector('.sa-avatar-edit');
  const fileInput  = document.createElement('input');
  fileInput.type   = 'file';
  fileInput.accept = 'image/*';

  const savedPhoto = localStorage.getItem('sa_avatar');
  if (savedPhoto) avatarEl.innerHTML = `<img src="${savedPhoto}" alt="avatar">`;

  avatarEdit.addEventListener('click', () => fileInput.click());
  avatarEl.addEventListener('click',   () => fileInput.click());

  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => {
      const dataUrl = e.target.result;
      localStorage.setItem('sa_avatar', dataUrl);
      avatarEl.innerHTML = `<img src="${dataUrl}" alt="avatar">`;
      toast('Foto atualizada.');
    };
    reader.readAsDataURL(file);
  });

  // ── Tab routing ──────────────────────────
  const loadedSections = new Set();

  const TAB_TITLES = {
    overview: 'Visão Geral', empresas: 'Empresas', usuarios: 'Usuários',
    seguranca: 'Segurança', bugs: 'Bugs', criar: 'Criar Empresa',
  };

  // Seção ativa no momento
  let activeSection = 'overview';

  function loadSection(name) {
    activeSection = name;
    document.querySelectorAll('.sa-nav-item[data-tab]').forEach(t =>
      t.classList.toggle('active', t.dataset.tab === name)
    );
    document.querySelectorAll('.sa-section').forEach(s =>
      s.classList.toggle('active', s.id === `tab-${name}`)
    );

    $('topbarTitle').textContent = TAB_TITLES[name] ?? '';

    if (loadedSections.has(name)) return;
    loadedSections.add(name);

    const loaders = { overview: loadOverview, empresas: loadEmpresas, usuarios: loadUsuarios, seguranca: loadSeguranca, bugs: loadBugs };
    loaders[name]?.();
  }

  document.querySelectorAll('.sa-nav-item[data-tab]').forEach(btn =>
    btn.addEventListener('click', () => loadSection(btn.dataset.tab))
  );

  loadSection('overview');

  // ── Logout ───────────────────────────────
  $('saLogoutBtn').addEventListener('click', async () => {
    await sb.auth.signOut();
    window.location.replace('/index.html');
  });

  // ── Refresh empresas ─────────────────────
  $('refreshEmpresas').addEventListener('click', () => {
    loadedSections.delete('empresas');
    loadEmpresas();
  });

  // ── Reset de senha ───────────────────────
  $('resetForm').addEventListener('submit', async () => {
    const email    = $('resetEmail').value.trim();
    const password = $('resetPassword').value;
    const msgEl    = $('resetMsg');
    const btn      = $('resetBtn');

    if (!email || password.length < 6) {
      setMsg(msgEl, 'e-mail inválido ou senha muito curta.', 'error');
      return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="sa-spinner"></span>';

    const { error } = await callEdgeFunction('admin-reset-password', { email, password });

    btn.disabled = false;
    btn.textContent = 'Resetar';

    if (error) {
      setMsg(msgEl, `Erro: ${error}`, 'error');
    } else {
      setMsg(msgEl, `✓ Senha de ${email} redefinida.`, 'success');
      $('resetEmail').value    = '';
      $('resetPassword').value = '';
    }
  });

  // ── Criar empresa ────────────────────────
  $('criarEmpresaForm').addEventListener('submit', async () => {
    const nome  = $('novaEmpresaNome').value.trim();
    const email = $('novaAdminEmail').value.trim();
    const senha = $('novaAdminSenha').value;
    const msgEl = $('criarMsg');
    const btn   = $('criarEmpresaBtn');

    if (!nome || !email || senha.length < 6) {
      setMsg(msgEl, 'preencha todos os campos corretamente.', 'error');
      return;
    }

    btn.disabled = true;
    btn.innerHTML = '<span class="sa-spinner"></span> criando...';

    const { error } = await callEdgeFunction('admin-create-company', {
      company_name:   nome,
      admin_email:    email,
      admin_password: senha,
    });

    btn.disabled = false;
    btn.textContent = 'Criar empresa e admin';

    if (error) {
      setMsg(msgEl, `Erro: ${error}`, 'error');
    } else {
      setMsg(msgEl, `✓ Empresa "${nome}" criada com sucesso.`, 'success');
      $('novaEmpresaNome').value = '';
      $('novaAdminEmail').value  = '';
      $('novaAdminSenha').value  = '';
      loadedSections.delete('empresas');
    }
  });

  // ─────────────────────────────────────────
  // REALTIME — subscriptions
  // Recarrega a seção ativa quando há mudança
  // nas tabelas relevantes.
  // ─────────────────────────────────────────
  function reloadActive(...sections) {
    sections.forEach(s => {
      loadedSections.delete(s);
      if (activeSection === s) {
        const loaders = { overview: loadOverview, empresas: loadEmpresas, usuarios: loadUsuarios, seguranca: loadSeguranca, bugs: loadBugs };
        loaders[s]?.();
        loadedSections.add(s);
      }
    });
  }

  sb.channel('sa-realtime')
    // companies → overview + empresas
    .on('postgres_changes', { event: '*', schema: 'public', table: 'companies' }, () => {
      toast('Empresa atualizada.', 'success');
      reloadActive('overview', 'empresas');
    })
    // profiles → overview + usuarios
    .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => {
      reloadActive('overview', 'usuarios');
    })
    // shifts → overview + bugs
    .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, () => {
      reloadActive('overview', 'bugs');
    })
    // access_logs → overview + seguranca
    .on('postgres_changes', { event: '*', schema: 'public', table: 'access_logs' }, () => {
      reloadActive('overview', 'seguranca');
    })
    .subscribe(status => {
      console.log('[SA] Realtime status:', status);
    });

  // ─────────────────────────────────────────
  // SECTION: VISÃO GERAL
  // ─────────────────────────────────────────
  async function loadOverview() {
    const [
      { data: empresas },
      { count: totalUsuarios },
      { data: turnosHoje },
      { data: logsRecentes },
    ] = await Promise.all([
      sb.from('companies').select('id, name, status, created_at'),
      sb.from('profiles').select('*', { count: 'exact', head: true }),
      sb.from('shifts').select('id').gte('date', todayISO().slice(0, 10)),
      sb.from('access_logs').select('*').order('created_at', { ascending: false }).limit(20),
    ]);

    const ativas      = empresas?.filter(e => e.status === 'active').length ?? 0;
    const bloqueadas  = empresas?.filter(e => e.status === 'blocked').length ?? 0;
    const falhasLogin = logsRecentes?.filter(l => l.event_type === 'login_failed' && daysAgo(l.created_at) <= 7).length ?? 0;

    const { data: ultimosTurnos } = await sb.from('shifts').select('company_id, date').order('date', { ascending: false });
    const lastShiftMap = {};
    ultimosTurnos?.forEach(t => { if (!lastShiftMap[t.company_id]) lastShiftMap[t.company_id] = t.date; });

    const inativas = empresas?.filter(e => {
      const last = lastShiftMap[e.id];
      return !last || daysAgo(last) >= 7;
    }).map(e => ({ ...e, last_shift_at: lastShiftMap[e.id] ?? null })) ?? [];

    $('countAtivas').textContent      = ativas;
    $('countBloqueadas').textContent  = bloqueadas;
    $('countUsuarios').textContent    = totalUsuarios ?? '—';
    $('countTurnos').textContent      = turnosHoje?.length ?? 0;
    $('countFalhas').textContent      = falhasLogin;
    $('countIncompletos').textContent = inativas.length;

    renderInativas(inativas);
    renderRecentLogs(logsRecentes ?? []);
  }

  function renderInativas(list) {
    const el = $('inativasList');
    if (!list.length) {
      el.innerHTML = '<p class="sa-empty">nenhuma empresa inativa.</p>';
      return;
    }
    el.innerHTML = `
      <div class="sa-table-wrapper">
        <table class="sa-table">
          <thead><tr><th>Empresa</th><th>Status</th><th>Último turno</th><th>Dias inativa</th></tr></thead>
          <tbody>
            ${list.map(e => `
              <tr>
                <td>${e.name}</td>
                <td>${badgeStatus(e.status)}</td>
                <td class="td-soft">${fmt(e.last_shift_at)}</td>
                <td class="td-warn">${daysAgo(e.last_shift_at) === Infinity ? 'nunca' : daysAgo(e.last_shift_at) + 'd'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`;
  }

  function renderRecentLogs(logs) {
    const el = $('recentLogs');
    if (!logs.length) {
      el.innerHTML = '<p class="sa-empty">sem logs recentes.</p>';
      return;
    }
    el.innerHTML = logs.map(l => `
      <div class="log-entry">
        <span class="log-dot ${l.event_type === 'login_failed' ? 'failed' : 'success'}"></span>
        <span class="log-time">${fmt(l.created_at)}</span>
        <span class="log-email">${l.email ?? '—'}</span>
        <span class="log-action td-soft">${l.event_type ?? ''}</span>
      </div>
    `).join('');
  }

  // ─────────────────────────────────────────
  // SECTION: EMPRESAS
  // ─────────────────────────────────────────
  async function loadEmpresas() {
    const { data: companies } = await sb.from('companies').select('id, name, status, created_at').order('created_at', { ascending: false });
    const { data: profiles }  = await sb.from('profiles').select('company_id');
    const { data: shifts }    = await sb.from('shifts').select('company_id, date').order('date', { ascending: false });

    const userCount = {};
    profiles?.forEach(p => { userCount[p.company_id] = (userCount[p.company_id] ?? 0) + 1; });

    const lastShift = {};
    shifts?.forEach(s => { if (!lastShift[s.company_id]) lastShift[s.company_id] = s.date; });

    const data = companies?.map(c => ({
      ...c,
      last_shift_at: lastShift[c.id] ?? null,
      user_count: userCount[c.id] ?? 0,
    }));

    renderEmpresasTable(data ?? []);
  }

  function renderEmpresasTable(list) {
    const tbody = $('empresasBody');
    if (!list.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="sa-empty">nenhuma empresa.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map(e => `
      <tr>
        <td><strong>${e.name}</strong></td>
        <td>${badgeStatus(e.status)}</td>
        <td class="td-soft">${fmt(e.created_at)}</td>
        <td class="td-soft">${fmt(e.last_shift_at)}</td>
        <td class="td-mid">${e.user_count ?? '—'}</td>
        <td>
          ${e.status === 'active'
            ? `<button class="sa-btn danger" onclick="toggleEmpresa('${e.id}','block')">Bloquear</button>`
            : `<button class="sa-btn success" onclick="toggleEmpresa('${e.id}','unblock')">Desbloquear</button>`
          }
        </td>
      </tr>
    `).join('');
  }

  window.toggleEmpresa = async (id, action) => {
    const newStatus = action === 'block' ? 'blocked' : 'active';
    const { error } = await sb.from('companies').update({ status: newStatus }).eq('id', id);
    if (error) { toast('Erro ao atualizar empresa.', 'error'); return; }
    toast(`Empresa ${action === 'block' ? 'bloqueada' : 'desbloqueada'}.`);
    loadedSections.delete('empresas');
    loadEmpresas();
  };

  // ─────────────────────────────────────────
  // SECTION: USUÁRIOS
  // ─────────────────────────────────────────
  async function loadUsuarios() {
    const { data } = await sb
      .from('profiles')
      .select('id, email, role, company_id, created_at, companies(name)')
      .order('created_at', { ascending: false });

    const tbody = $('usuariosBody');
    if (!data?.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="sa-empty">nenhum usuário.</td></tr>';
      return;
    }
    tbody.innerHTML = data.map(u => `
      <tr>
        <td>${u.email}</td>
        <td><span class="sa-badge ${u.role === 'admin' ? 'warn' : 'active'}">${u.role}</span></td>
        <td class="td-soft">${u.companies?.name ?? '—'}</td>
        <td class="td-soft">${fmt(u.created_at)}</td>
      </tr>
    `).join('');
  }

  // ─────────────────────────────────────────
  // SECTION: SEGURANÇA
  // ─────────────────────────────────────────
  async function loadSeguranca() {
    const { data: logs } = await sb
      .from('access_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(200);

    const all   = logs ?? [];
    const today = all.filter(l => l.event_type === 'login_failed' && daysAgo(l.created_at) === 0);
    const week  = all.filter(l => l.event_type === 'login_failed' && daysAgo(l.created_at) <= 7);

    $('secFalhasHoje').textContent = today.length;
    $('secFalhas7d').textContent   = week.length;
    $('secBloqueados').textContent = all.filter(l => l.event_type === 'blocked').length;

    const logsEl = $('logsBody');
    logsEl.innerHTML = all.map(l => `
      <div class="log-entry">
        <span class="log-dot ${l.event_type === 'login_success' ? 'success' : l.event_type === 'blocked' ? 'blocked' : 'failed'}"></span>
        <span class="log-time">${fmt(l.created_at)}</span>
        <span class="log-email">${l.email ?? '—'}</span>
        <span class="log-action td-soft">${l.ip ?? ''}</span>
        <span class="${l.event_type === 'login_success' ? 'td-green' : 'td-red'}">${l.event_type ?? '—'}</span>
      </div>
    `).join('') || '<p class="sa-empty">sem registros.</p>';
  }

  // ─────────────────────────────────────────
  // SECTION: BUGS
  // ─────────────────────────────────────────
  async function loadBugs() {
    const [{ data: semMaqNull }, { data: semMaqVazio }] = await Promise.all([
      sb.from('shifts').select('date, company_id, operator_name, kiosk_id, companies(name), kiosks(name)').is('machines', null).order('date', { ascending: false }).limit(50),
      sb.from('shifts').select('date, company_id, operator_name, kiosk_id, companies(name), kiosks(name)').eq('machines', '[]').order('date', { ascending: false }).limit(50),
    ]);

    const semMaqAll = [...(semMaqNull ?? []), ...(semMaqVazio ?? [])];
    const seen = new Set();
    const semMaq = semMaqAll.filter(r => {
      const key = `${r.date}-${r.company_id}-${r.operator_name}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).slice(0, 50);

    const { data: semResp } = await sb
      .from('shifts')
      .select('date, company_id, operator_name, note, companies(name)')
      .not('note', 'is', null)
      .eq('note_read', false)
      .lte('date', daysAgoISO(3).slice(0, 10))
      .order('date', { ascending: false })
      .limit(50);

    const { data: reconErros } = await sb
      .from('shifts')
      .select('company_id, operator_name, difference, companies(name)')
      .neq('difference', 0)
      .order('difference', { ascending: true })
      .limit(30);

    $('bugsSemMaquininha').innerHTML = semMaq?.length
      ? semMaq.map(r => `<tr><td class="td-soft">${r.date ?? '—'}</td><td>${r.companies?.name ?? '—'}</td><td class="td-mid">${r.operator_name ?? '—'}</td><td class="td-soft">${r.kiosks?.name ?? '—'}</td></tr>`).join('')
      : '<tr><td colspan="4" class="sa-empty">nenhum registro.</td></tr>';

    $('bugsSemResposta').innerHTML = semResp?.length
      ? semResp.map(r => `<tr><td class="td-soft">${r.date ?? '—'}</td><td>${r.companies?.name ?? '—'}</td><td class="td-mid">${r.operator_name ?? '—'}</td><td class="td-warn">${r.note?.slice(0, 60) ?? '—'}</td></tr>`).join('')
      : '<tr><td colspan="4" class="sa-empty">nenhum registro.</td></tr>';

    $('bugsReconciliacoes').innerHTML = reconErros?.length
      ? reconErros.map(r => `<tr><td>${r.companies?.name ?? '—'}</td><td class="td-mid">${r.operator_name ?? '—'}</td><td class="td-red">R$ ${Number(r.difference).toFixed(2)}</td></tr>`).join('')
      : '<tr><td colspan="3" class="sa-empty">nenhum registro.</td></tr>';
  }

} // fim initApp()
