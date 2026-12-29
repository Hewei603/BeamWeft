import { getLang, setLang } from './i18n.js';

// Traditional Mongolian is limited to the homepage navigation and introductions.
// Buttons, formulas and the interactive lab continue to use the selected UI language.
const passages = [
  ['home.lede',
    'ᠨᠢᠭᠡ ᠪᠠᠭᠴᠠ ᠭᠡᠷᠡᠯ ᠡᠴᠡ ᠭᠡᠷᠡᠯ ᠦᠨ ᠤᠬᠠᠭᠠᠨ ᠤ ᠪᠦᠲᠦᠨ ᠰᠢᠰᠲ᠋ᠧᠮ ᠬᠦᠷᠲᠡᠯ᠎ᠡ᠃',
    'BeamWeft ᠪᠣᠯ ᠯᠠᠢᠰᠧᠷ ᠪᠠ ᠭᠡᠷᠡᠯ ᠦᠨ ᠤᠬᠠᠭᠠᠨ ᠤ ᠲᠣᠭᠠᠴᠠᠭᠠᠨ ᠤ ᠵᠥᠭᠡᠯᠡᠨ ᠬᠡᠷᠡᠭᠰᠡᠯ ᠶᠤᠮ᠃ ᠭᠡᠷᠡᠯ ᠦᠨ ᠵᠠᠮ ᠢ ᠵᠢᠷᠤᠵᠤ᠂ ᠭᠡᠷᠡᠯ ᠬᠡᠷᠬᠢᠨ ᠲᠠᠷᠬᠠᠬᠤ ᠶᠢ ᠦᠵᠡᠵᠦ ᠪᠣᠯᠣᠨ᠎ᠠ᠃'],
  ['ch1.title',
    'ᠭᠡᠷᠡᠯ ᠦᠨ ᠲᠠᠷᠬᠠᠯᠲᠠ',
    'ᠭᠡᠷᠡᠯ ᠦᠨ ᠪᠠᠭᠴᠠ ᠯᠢᠨᠽ᠎ᠡ ᠪᠡᠷ ᠨᠡᠪᠲᠡᠷᠡᠭᠡᠳ ᠬᠠᠮᠢᠭ᠎ᠠ ᠬᠠᠮᠤᠭ ᠤᠨ ᠨᠠᠷᠢᠨ ᠪᠣᠯᠬᠤ᠂ ᠲᠡᠨᠳᠡᠬᠢ ᠷᠠᠳᠢᠦᠰ ᠨᠢ ᠬᠡᠳᠦᠢ ᠪᠠᠶᠢᠬᠤ ᠶᠢ ABCD ᠮᠠᠲ᠋ᠷᠢᠼ ᠢᠶᠠᠷ ᠲᠣᠭᠠᠴᠠᠭᠤᠯᠤᠨ᠎ᠠ᠃'],
  ['ch2.title',
    'ᠲᠣᠭᠲᠠᠪᠤᠷᠢᠲᠠᠢ ᠮᠤᠵᠢ',
    'ᠲᠣᠯᠢ ᠨᠤᠭᠤᠳ ᠤᠨ ᠬᠣᠭᠣᠷᠣᠨᠳᠤ ᠶᠢᠨ ᠵᠠᠢ ᠶᠢ ᠥᠭᠡᠷᠴᠢᠯᠡᠵᠦ᠂ ᠲᠣᠭᠲᠠᠪᠤᠷᠢᠲᠠᠢ ᠮᠤᠵᠢ ᠶᠢ ᠣᠯᠣᠨ᠎ᠠ᠃ ᠲᠠᠯᠠᠰᠲᠤ ᠬᠠᠯᠠᠬᠤ ᠳᠤ ᠭᠡᠷᠡᠯ ᠦᠨ ᠪᠠᠭᠴᠠ ᠬᠡᠷᠬᠢᠨ ᠥᠭᠡᠷᠴᠢᠯᠡᠭᠳᠡᠬᠦ ᠶᠢ ᠦᠵᠡᠨ᠎ᠡ᠃'],
  ['ch3.title',
    'ᠳᠠᠯᠭᠢᠶᠠᠨ ᠤ ᠤᠷᠲᠤ',
    'ᠲᠠᠯᠠᠰᠲᠤ ᠶᠢᠨ ᠲᠥᠷᠥᠯ ᠪᠠ ᠭᠡᠷᠡᠯ ᠦᠨ ᠳᠠᠯᠭᠢᠶᠠᠨ ᠤ ᠤᠷᠲᠤ ᠶᠢ ᠰᠣᠩᠭᠣᠵᠤ᠂ ᠹᠠᠽ ᠤᠨ ᠲᠣᠬᠢᠷᠠᠯ ᠤᠨ ᠥᠨᠴᠥᠭ ᠪᠠ ᠳᠠᠪᠲᠠᠮᠵᠢ ᠬᠤᠪᠢᠷᠠᠭᠤᠯᠬᠤ ᠠᠰᠢᠭᠲᠤ ᠦᠢᠯᠡᠳᠦᠯ ᠢ ᠲᠣᠭᠠᠴᠠᠭᠤᠯᠤᠨ᠎ᠠ᠃'],
  ['ch4.title',
    'ᠢᠮᠫᠦ᠋ᠯᠢᠰ ᠪᠠ ᠨᠢᠮᠭᠡᠨ ᠬᠠᠯᠢᠰᠤ',
    'ᠯᠠᠢᠰᠧᠷ ᠦᠨ ᠢᠮᠫᠦ᠋ᠯᠢᠰ ᠢ ᠰᠤᠩᠭᠠᠬᠤ ᠪᠤᠶᠤ ᠠᠭᠰᠢᠶᠠᠬᠤ ᠳᠤ ᠦᠷᠭᠦᠯᠵᠢᠯᠡᠬᠦ ᠴᠠᠭ ᠨᠢ ᠬᠡᠷᠬᠢᠨ ᠥᠭᠡᠷᠴᠢᠯᠡᠭᠳᠡᠬᠦ ᠶᠢ ᠦᠵᠡᠨ᠎ᠡ᠃ ᠣᠯᠠᠨ ᠳᠠᠪᠬᠤᠷ ᠨᠢᠮᠭᠡᠨ ᠬᠠᠯᠢᠰᠤ ᠨᠤ ᠭᠡᠷᠡᠯ ᠣᠶᠢᠯᠭᠠᠬᠤ ᠬᠡᠮᠵᠢᠶ᠎ᠡ ᠶᠢ ᠲᠣᠭᠠᠴᠠᠭᠤᠯᠤᠨ᠎ᠠ᠃'],
  ['ch5.title',
    'ᠭᠡᠷᠡᠯ ᠦᠨ ᠳ᠋ᠢᠹᠷᠠᠺᠼᠢ',
    'ᠭᠡᠷᠡᠯ ᠵᠢᠵᠢᠭ ᠨᠦᠬᠡ ᠪᠡᠷ ᠨᠡᠪᠲᠡᠷᠡᠭᠰᠡᠨ ᠦ ᠳᠠᠷᠠᠭ᠎ᠠ ᠭᠡᠷᠡᠯ ᠦᠨ ᠬᠦᠴᠦ ᠬᠡᠷᠬᠢᠨ ᠬᠤᠪᠢᠶᠠᠷᠢᠯᠠᠭᠳᠠᠬᠤ ᠶᠢ ᠬᠣᠶᠠᠷ ᠬᠡᠮᠵᠢᠭᠳᠡᠯᠲᠦ ᠵᠢᠷᠤᠭ ᠠᠴᠠ ᠦᠵᠡᠨ᠎ᠡ᠃'],
  ['lab.title',
    'ᠲᠤᠷᠰᠢᠵᠤ ᠦᠵᠡᠬᠦ',
    'ᠬᠣᠶᠠᠷ ᠲᠣᠯᠢ ᠶᠢᠨ ᠬᠣᠭᠣᠷᠣᠨᠳᠤ ᠶᠢᠨ ᠵᠠᠢ ᠶᠢ ᠥᠭᠡᠷᠴᠢᠯᠡᠵᠦ᠂ ᠭᠡᠷᠡᠯ ᠦᠨ ᠪᠠᠭᠴᠠ ᠬᠡᠷᠬᠢᠨ ᠥᠭᠡᠷᠴᠢᠯᠡᠭᠳᠡᠬᠦ ᠶᠢ ᠠᠵᠢᠭᠯᠠᠭᠠᠷᠠᠢ᠃'],
  ['bench.title',
    'ᠭᠡᠷᠡᠯ ᠦᠨ ᠤᠬᠠᠭᠠᠨ ᠤ ᠲᠤᠷᠰᠢᠯᠲᠠ',
    'ᠯᠢᠨᠽ᠎ᠡ᠂ ᠲᠣᠯᠢ᠂ ᠲᠠᠯᠠᠰᠲᠤ ᠶᠢ ᠳᠡᠰ ᠳᠡᠰ ᠢᠶᠡᠷ ᠨᠢ ᠪᠠᠶᠢᠷᠢᠯᠠᠭᠤᠯᠵᠤ᠂ ᠭᠡᠷᠡᠯ ᠦᠨ ᠵᠠᠮ ᠢ ᠵᠣᠬᠢᠶᠠᠨ᠎ᠠ᠃ ᠥᠪᠡᠷ ᠦᠨ ᠵᠣᠬᠢᠶᠠᠮᠵᠢ ᠪᠠᠨ ᠬᠠᠳᠠᠭᠠᠯᠠᠵᠤ᠂ ᠳᠠᠬᠢᠨ ᠨᠡᠭᠡᠭᠡᠵᠦ ᠵᠠᠰᠠᠵᠤ ᠪᠣᠯᠣᠨ᠎ᠠ᠃'],
  ['dl.title',
    'ᠲᠠᠲᠠᠵᠤ ᠠᠪᠬᠤ',
    'ᠵᠥᠭᠡᠯᠡᠨ ᠬᠡᠷᠡᠭᠰᠡᠯ ᠢ ᠦᠨ᠎ᠡ ᠲᠥᠯᠥᠪᠦᠷᠢ ᠦᠭᠡᠢ ᠲᠠᠲᠠᠵᠤ ᠠᠪᠴᠤ ᠪᠣᠯᠣᠨ᠎ᠠ᠃ ᠡᠬᠢ ᠺᠣᠳ᠋ ᠢ GitHub ᠳᠡᠭᠡᠷ᠎ᠡ ᠨᠡᠶᠢᠲᠡᠯᠡᠭᠰᠡᠨ ᠪᠠᠶᠢᠨ᠎ᠠ᠃'],
  ['comm.title',
    'ᠬᠠᠮᠲᠤᠷᠠᠨ ᠠᠵᠢᠯᠯᠠᠬᠤ',
    'ᠲᠠ ᠲᠣᠭᠠᠴᠠᠭᠠᠨ ᠤ ᠦᠷ᠎ᠡ ᠳ᠋ᠦᠩ ᠢ ᠲᠤᠷᠰᠢᠯᠲᠠ ᠶᠢᠨ ᠳ᠋ᠦᠩ ᠲᠡᠢ ᠬᠠᠷᠢᠴᠠᠭᠤᠯᠵᠤ᠂ ᠰᠠᠨᠠᠯ ᠵᠥᠪᠯᠡᠮᠵᠢ ᠪᠡᠨ ᠪᠢᠳᠡᠨ ᠳᠦ ᠢᠷᠡᠭᠦᠯᠦᠨ᠎ᠡ ᠦᠦ᠃'],
];

const picker = document.querySelector('[data-home-language]');
const summary = picker.querySelector('summary');
const nav = document.getElementById('primary-nav');
const language = 'mn-Mong';
const preference = 'beamweft-home-copy';
const navigation = {
  'nav.workbench': 'ᠠᠵᠢᠯ ᠤᠨ ᠲᠠᠪᠴᠠᠩ',
  'nav.agents': 'Agent · MCP',
  'nav.docs': 'ᠵᠠᠭᠠᠪᠤᠷᠢ',
  'nav.kb': 'ᠮᠡᠳᠡᠯᠭᠡ ᠶᠢᠨ ᠰᠠᠩ',
  'nav.tools': 'ᠲᠣᠭᠠᠴᠠᠭᠤᠷ',
  'nav.benchmarks': 'ᠰᠢᠯᠭᠠᠯᠲᠠ',
  'nav.downloads': 'ᠲᠠᠲᠠᠵᠤ ᠠᠪᠬᠤ',
  'nav.github': 'GitHub',
  'nav.community': 'ᠬᠠᠷᠢᠯᠴᠠᠭ᠎ᠠ',
};

function displayLanguage(lang) {
  for (const option of picker.querySelectorAll('[data-choice]')) {
    const selected = option.dataset.choice === lang;
    option.setAttribute('aria-pressed', String(selected));
    if (selected) summary.replaceChildren(option.firstElementChild.cloneNode(true));
  }
  summary.setAttribute('aria-label', {zh: '首页语言', en: 'Homepage language', 'mn-Mong': 'ᠬᠡᠯᠡ'}[lang]);
  summary.lang = lang;
  document.documentElement.toggleAttribute('data-home-mn', lang === language);
}

function showMongolian() {
  nav.lang = language;
  for (const link of nav.querySelectorAll('a[data-i18n]')) {
    link.textContent = navigation[link.dataset.i18n] || link.textContent;
  }
  const badge = document.querySelector('.beam-hero-copy .eyebrow');
  const version = badge.textContent.match(/v[\d.]+/)?.[0];
  badge.lastChild.textContent = ['APACHE-2.0', version, 'MCP'].filter(Boolean).join(' · ');
  for (const [key, title, text] of passages) {
    const heading = document.querySelector(`[data-i18n="${key}"],[data-i18n-html="${key}"]`);
    const paragraph = heading?.nextElementSibling;
    if (!paragraph?.matches('p')) continue;
    const group = document.createElement('div');
    group.lang = language;
    group.className = 'mn-reading';
    heading.before(group);
    group.append(heading, paragraph);
    heading.textContent = title;
    paragraph.textContent = text;
  }
}

const requested = new URL(location.href).searchParams.get('lang');
let saved;
try { saved = localStorage.getItem(preference); } catch {}
const initial = (requested || saved) === language ? language : getLang();
if (initial === language) showMongolian();
displayLanguage(initial);
picker.hidden = false;

picker.addEventListener('click', event => {
  const choice = event.target.closest('[data-choice]');
  if (!choice) {
    const openMenu = document.querySelector('[data-menu-toggle][aria-expanded="true"]');
    openMenu?.click();
    return;
  }
  picker.open = false;
  summary.focus();
  const next = choice.dataset.choice;
  if (next === language) {
    try { localStorage.setItem(preference, language); } catch {}
    const url = new URL(location.href);
    url.searchParams.set('lang', language);
    try { history.replaceState(history.state, '', url); } catch {}
    if (nav.lang !== language) showMongolian();
  } else {
    try { localStorage.removeItem(preference); } catch {}
    nav.removeAttribute('lang');
    for (const group of document.querySelectorAll('.mn-reading')) group.replaceWith(...group.children);
    setLang(next);
  }
  displayLanguage(next);
  window.dispatchEvent(new Event('resize'));
});

document.addEventListener('click', event => {
  if (!picker.contains(event.target)) picker.open = false;
});
picker.addEventListener('keydown', event => {
  if (event.key === 'Escape' && picker.open) {
    picker.open = false;
    summary.focus();
  }
});
picker.addEventListener('focusout', event => {
  if (event.relatedTarget && !picker.contains(event.relatedTarget)) picker.open = false;
});
