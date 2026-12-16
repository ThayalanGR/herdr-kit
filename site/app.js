const tabList = document.querySelector('.feature-tabs');
const tabs = Array.from(tabList.querySelectorAll('button'));
const panels = tabs.map(tab => document.getElementById(tab.getAttribute('aria-controls')));

function showScene(index, focus = false) {
  tabs.forEach((tab, position) => {
    const active = position === index;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    panels[position].hidden = !active;
  });
  if (focus) tabs[index].focus();
}

tabList.setAttribute('role', 'tablist');
tabs.forEach((tab, index) => {
  tab.setAttribute('role', 'tab');
  panels[index].setAttribute('role', 'tabpanel');
  panels[index].tabIndex = 0;
  tab.addEventListener('click', () => showScene(index));
  tab.addEventListener('keydown', event => {
    const adjacent = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const next = adjacent[event.key];
    if (next === undefined) return;
    event.preventDefault();
    showScene(next, true);
  });
});
showScene(0);
tabList.hidden = false;
const gear = document.querySelector('#gear');
gear.hidden = false;
gear.addEventListener('click', () => showScene(tabs.indexOf(document.querySelector('#tab-settings')), true));

const search = document.querySelector('#find-docs');
const result = document.querySelector('#search-result');
const topics = Array.from(document.querySelectorAll('#doc-topics details'));
const topicText = topics.map(topic => topic.textContent.toLowerCase());
let openBeforeSearch;

search.addEventListener('input', () => {
  const terms = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (terms.length && !openBeforeSearch) {
    openBeforeSearch = topics.map(topic => topic.open);
  }
  let matches = 0;
  topics.forEach((topic, index) => {
    const match = terms.every(term => topicText[index].includes(term));
    topic.hidden = !match;
    if (terms.length) topic.open = match;
    else if (openBeforeSearch) topic.open = openBeforeSearch[index];
    if (match) matches++;
  });
  if (!terms.length) openBeforeSearch = undefined;
  result.textContent = terms.length
    ? (matches ? `${matches} matching ${matches === 1 ? 'topic' : 'topics'}` : 'No matching topics')
    : '';
});

function openTopic(hash) {
  const topic = topics.find(item => `#${item.id}` === hash);
  if (!topic) return;
  const wasHidden = topic.hidden;
  if (wasHidden) {
    search.value = '';
    search.dispatchEvent(new Event('input'));
  }
  topic.open = true;
  if (wasHidden) topic.scrollIntoView();
}

document.querySelector('#doc-search').hidden = false;
document.querySelectorAll('a[href^="#"]').forEach(link => {
  link.addEventListener('click', () => openTopic(link.hash));
});
window.addEventListener('hashchange', () => openTopic(location.hash));
openTopic(location.hash);
