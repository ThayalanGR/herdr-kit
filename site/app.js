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

const viewer = document.querySelector('#preview dialog');
const enlarged = viewer.querySelector('.enlarged');
if (typeof viewer.showModal === 'function') {
  document.querySelectorAll('.capture').forEach(link => {
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      const image = link.querySelector('img').cloneNode();
      image.loading = 'eager';
      enlarged.replaceChildren(image);
      viewer.showModal();
      const position = getComputedStyle(link.querySelector('img')).objectPosition;
      // Align the review terminal at the start of its code, leaving a small gutter.
      enlarged.scrollLeft = link.closest('#workspace-review')
        ? enlarged.scrollWidth * 0.205 - enlarged.clientWidth * 0.04
        : (enlarged.scrollWidth - enlarged.clientWidth) * parseFloat(position) / 100;
    });
  });
  viewer.addEventListener('click', event => {
    if (event.target === viewer || event.target.tagName === 'IMG') viewer.close();
  });
}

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
