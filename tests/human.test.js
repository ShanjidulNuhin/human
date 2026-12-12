import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HumanStateEngine } from '../server/engine/humanState.js';
import { MemoryStore } from '../server/engine/memoryStore.js';
import { generateHumanMousePath, generateHumanTypingPlan } from '../server/engine/motorEngine.js';
import { VirtualBrowser } from '../server/engine/virtualBrowser.js';
import { HumanAgent } from '../server/engine/humanAgent.js';
import {
  buildResearchPortalLinks,
  extractStructuredResearchFields,
  searchAcademicPapers,
} from '../server/engine/researchService.js';
import { createZipBuffer, decodeDataImageUri, fetchImageBuffer } from '../server/engine/imageDownload.js';
import { createServerApp } from '../server/index.js';
import { extractNumberValue, normalizeUserIntentText } from '../server/engine/languageService.js';
import { extractRequestedCount, formatToTwoLines, parseKnowledgeQuery } from '../server/engine/knowledgeService.js';
import { searchImages } from '../server/engine/imageService.js';
import { BrainAdapter } from '../server/engine/brainAdapter.js';

test('HumanStateEngine adjusts typing speed & typo rate under fatigue', () => {
  const fresh = new HumanStateEngine({ energy: 0.95 });
  const tired = new HumanStateEngine({ energy: 0.22 });

  const freshMods = fresh.getBehaviorModifiers();
  const tiredMods = tired.getBehaviorModifiers();

  assert.ok(freshMods.effectiveWpm > tiredMods.effectiveWpm, 'Fresh human should type faster than tired human');
  assert.ok(tiredMods.typoRate > freshMods.typoRate, 'Tired human should have higher typo rate');
  assert.equal(tiredMods.mood, 'tired');
  assert.equal(fresh.personality.name, 'Saide');

  fresh.updatePersonality({ voiceGender: 'male' });
  assert.equal(fresh.personality.voiceGender, 'male');
  fresh.updatePersonality({ voiceGender: 'female' });
  assert.equal(fresh.personality.voiceGender, 'female');
});

test('MemoryStore extracts user facts and ranks relevant memories', () => {
  const mem = new MemoryStore(null);
  mem.extractFactsFromText('Hi, my name is Alex and I really like solar technology.');
  mem.addEpisode({
    type: 'research',
    summary: 'Looked up solar panel efficiency benchmarks.',
    mood: 'curious',
    salience: 0.9,
    tags: ['solar', 'energy'],
  });

  const recalled = mem.recall('solar panels', 5);
  assert.ok(recalled.semantic.some((s) => s.value.includes('Alex')));
  assert.ok(recalled.episodic[0].summary.includes('solar panel'));
});

test('motorEngine generates Bezier mouse path ending at target and self-corrected typing', () => {
  const path = generateHumanMousePath(100, 100, 520, 340, { overshootProb: 1.0 });
  assert.ok(path.length >= 12);
  const last = path[path.length - 1];
  assert.equal(last.x, 520);
  assert.equal(last.y, 340);

  // Reconstruct typed output with 50% typo rate to ensure backspaces still yield exact string
  const targetText = 'Hello human world!';
  const plan = generateHumanTypingPlan(targetText, { effectiveWpm: 60, typoRate: 0.5 });
  let buffer = '';
  for (const step of plan) {
    if (step.type === 'backspace') buffer = buffer.slice(0, -1);
    else if (step.type === 'char') buffer += step.char;
  }
  assert.equal(buffer, targetText);
});

test('VirtualBrowser supports search, article view, notes, and tasks', () => {
  const vb = new VirtualBrowser();
  vb.clickElement('searchInput');
  for (const ch of 'solar') {
    vb.applyKeystroke({ type: 'char', char: ch });
  }
  vb.clickElement('searchBtn');
  assert.ok(vb.searchResults[0].id === 'solar-energy');

  vb.clickElement('result:solar-energy');
  assert.ok(vb.getActiveTab().url.startsWith('browser://article/'));

  vb.clickElement('saveToNotesBtn');
  assert.ok(vb.notes.some((n) => n.title.includes('Solar')));

  vb.clickElement('tab:tab-3');
  vb.clickElement('taskInput');
  for (const ch of 'Buy coffee') {
    vb.applyKeystroke({ type: 'char', char: ch });
  }
  vb.clickElement('addTaskBtn');
  assert.ok(vb.tasks.some((t) => t.text === 'Buy coffee'));
});

test('VirtualBrowser persists notes to disk and supports addNote/deleteNote', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vh-notes-'));
  const notesFile = path.join(tmpDir, 'notes.json');

  const vb1 = new VirtualBrowser({ notesFilePath: notesFile });
  const created = vb1.addNote({ title: 'Solar Summary', body: 'Tandem cells reach >33%.', author: 'Saide' });
  assert.ok(created && created.id);

  const vb2 = new VirtualBrowser({ notesFilePath: notesFile });
  assert.ok(vb2.notes.some((n) => n.title === 'Solar Summary' && n.body.includes('33%')));

  assert.equal(vb2.deleteNote(created.id), true);
  assert.equal(vb2.notes.some((n) => n.id === created.id), false);
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('researchService extracts Dataset, Accuracy, and Research Gap and builds portal links', async () => {
  const portals = buildResearchPortalLinks('diabetic retinopathy');
  assert.ok(portals.some((p) => p.name === 'Google Scholar' && p.url.includes('scholar.google.com')));
  assert.ok(portals.some((p) => p.name === 'arXiv'));

  const extracted = extractStructuredResearchFields({
    title: 'Diabetic Retinopathy Detection using Vision Transformer',
    abstract:
      'We propose a Vision Transformer trained on the EyePACS and APTOS datasets. Experimental results achieved 96.4% accuracy and AUC 0.98. However, generalization to low-resolution handheld fundus cameras remains a challenge.',
  });
  assert.ok(extracted.datasetUsed.includes('EyePACS'));
  assert.ok(extracted.accuracy.includes('96.4%'));
  assert.ok(extracted.researchGap.toLowerCase().includes('however') || extracted.researchGap.toLowerCase().includes('challenge'));

  const offlineRes = await searchAcademicPapers('diabetic retinopathy', { useNetwork: false });
  assert.ok(offlineRes.papers.length >= 1);
  assert.ok(offlineRes.papers[0].scholarUrl.includes('scholar.google.com'));

  const vb = new VirtualBrowser();
  vb.setResearchResults('diabetic retinopathy', offlineRes);
  const savedNote = vb.saveArticleAsResearchNote(vb.searchResults[0]);
  assert.ok(savedNote.paperMeta);
  assert.ok(savedNote.paperMeta.datasetUsed);
  assert.ok(savedNote.paperMeta.accuracy);
  assert.ok(savedNote.paperMeta.researchGap);
  assert.ok(savedNote.paperMeta.scholarUrl.includes('scholar.google.com'));
});

test('HumanAgent starts with empty chat and enforces 1-10 paper count + skips already-reviewed papers', async () => {
  const agent = new HumanAgent();
  assert.equal(agent.chatHistory.length, 0, 'Chat should have no inbuilt initial message');

  // Task workflow still works
  const res = await agent.receiveUserMessage('Add a task: Test the human simulator');
  assert.ok(res.reply.text.length > 0);
  await agent.actionQueue;
  assert.ok(agent.browser.tasks.some((t) => t.text.includes('Test the human simulator')));

  // Research topic triggers "How many papers you want me to review?"
  const askRes = await agent.runResearchTopic('diabetic retinopathy');
  assert.equal(askRes.awaitingCount, true);
  assert.ok(askRes.reply.text.includes('How many papers you want me to review?'));

  // Invalid counts (<1 or >10) should be rejected
  const invalidHigh = await agent.receiveUserMessage('12');
  assert.equal(invalidHigh.awaitingCount, true);
  const invalidLow = await agent.receiveUserMessage('0');
  assert.equal(invalidLow.awaitingCount, true);

  // Valid count (2) reviews 2 unique papers
  const valid = await agent.receiveUserMessage('2');
  assert.equal(valid.startedResearch.count, 2);
  await agent.actionQueue;

  const firstRoundNotes = agent.browser.notes.filter((n) => n.paperMeta);
  assert.equal(firstRoundNotes.length, 2);
  const firstTitles = new Set(firstRoundNotes.map((n) => n.title));
  const firstUrls = new Set(firstRoundNotes.map((n) => n.paperMeta.url));
  assert.equal(firstTitles.size, 2);

  // Second request on same topic should skip the 2 already-reviewed papers and find 2 different ones
  await agent.runResearchTopic('diabetic retinopathy');
  const valid2 = await agent.receiveUserMessage('2');
  assert.equal(valid2.startedResearch.count, 2);
  await agent.actionQueue;

  const allPaperNotes = agent.browser.notes.filter((n) => n.paperMeta);
  assert.equal(allPaperNotes.length, 4);
  const uniqueTitles = new Set(allPaperNotes.map((n) => n.title));
  const uniqueUrls = new Set(allPaperNotes.map((n) => n.paperMeta.url));
  assert.equal(uniqueTitles.size, 4, 'Should never review the same paper title twice');
  assert.equal(uniqueUrls.size, 4, 'Should skip already-reviewed paper links and pick new ones');
  assert.ok(firstTitles.size === 2 && firstUrls.size === 2);

  agent.stopLoop();
});

test('HumanAgent handles conversational research-paper confirm flow and manual Google search', async () => {
  const agent = new HumanAgent();

  // 1. User says "research paper" -> asks if they want research help
  const askHelp = await agent.receiveUserMessage('research paper');
  assert.equal(askHelp.reply.text, 'Do you want me to help you for research?');

  // 2. If user says "no" -> asks how it can help
  const sayNo = await agent.receiveUserMessage('no');
  assert.equal(sayNo.reply.text, 'Tell me how can I help you?');

  // 3. If user says "research paper" then "yes" -> asks for topic -> then asks paper count
  await agent.receiveUserMessage('research paper');
  const sayYes = await agent.receiveUserMessage('yes');
  assert.ok(sayYes.reply.text.toLowerCase().includes('topic'));
  const giveTopic = await agent.receiveUserMessage('brain tumor MRI');
  assert.equal(giveTopic.awaitingCount, true);
  assert.ok(giveTopic.reply.text.includes('How many papers you want me to review?'));
  await agent.receiveUserMessage('cancel');

  // 4. Random search -> manually searches Google
  const googleRes = await agent.receiveUserMessage('search random pizza recipe');
  assert.ok(googleRes.plan.actions.some((a) => a.type === 'google_search'));
  await agent.actionQueue;
  assert.ok(agent.browser.searchResults[0].url.includes('google.com/search?q='));

  // 5. Confirmation works with "confirm" as well as "yes"
  await agent.receiveUserMessage('research paper');
  const confirmRes = await agent.receiveUserMessage('confirm');
  assert.ok(confirmRes.reply.text.toLowerCase().includes('topic'));
  await agent.receiveUserMessage('cancel');

  // 6. Direct image request -> pops at frontImages (NOT in chatbox), and asking different info docks it under left
  const imgReq = await agent.receiveUserMessage('a beautiful tree image');
  assert.ok(imgReq.plan.actions.some((a) => a.type === 'fetch_image'));
  await agent.actionQueue;
  assert.ok(agent.frontImages.length >= 1, 'Expected images in frontImages');
  assert.ok(agent.frontImages[0].url || agent.frontImages[0].thumbUrl);
  assert.equal(agent.frontImages[0].hd, true);
  assert.ok((agent.frontImages[0].width || 0) >= 1200);
  assert.equal(agent.chatHistory.some((m) => Array.isArray(m.images) && m.images.length > 0), false);

  // Asking for different info moves frontImages into dockedImages (under screen on left)
  await agent.receiveUserMessage('search pizza');
  await agent.actionQueue;
  assert.equal(agent.frontImages.length, 0);
  assert.ok(agent.dockedImages.length >= 1);

  agent.stopLoop();
});

test('knowledgeService and BrainAdapter route factual & movie-list queries instead of casual chat', () => {
  const parsed = parseKnowledgeQuery('give/tell me movie list of sadie sink');
  assert.equal(parsed.subject.toLowerCase(), 'sadie sink');
  assert.equal(parsed.aspect, 'movies');

  const brain = new BrainAdapter();
  const stateSnapshot = new HumanStateEngine().getSnapshot();
  const memories = { episodic: [], semantic: [] };

  const moviePlan = brain.heuristicPlan({
    userMessage: 'give/tell me movie list of sadie sink',
    stateSnapshot,
    memories,
  });
  assert.equal(moviePlan.actions[0]?.type, 'lookup_knowledge');

  const whoPlan = brain.heuristicPlan({
    userMessage: 'who is Sadie Sink',
    stateSnapshot,
    memories,
  });
  assert.equal(whoPlan.actions[0]?.type, 'lookup_knowledge');

  const tiredPlan = brain.heuristicPlan({
    userMessage: 'Hey, I am feeling tired today',
    stateSnapshot,
    memories,
  });
  assert.ok(tiredPlan.reply.toLowerCase().includes('tired'));

  const parsedWeather = parseKnowledgeQuery('What is the weather in dhaka today?');
  assert.equal(parsedWeather.aspect, 'weather');
  assert.equal(parsedWeather.subject.toLowerCase(), 'dhaka');

  const weatherPlan = brain.heuristicPlan({
    userMessage: 'What is the weather in dhaka today?',
    stateSnapshot,
    memories,
  });
  assert.equal(weatherPlan.actions[0]?.type, 'lookup_knowledge');

  const twoLine = formatToTwoLines('Sentence one is short. Sentence two is clear. Sentence three should be trimmed.', 2);
  assert.equal(twoLine, 'Sentence one is short. Sentence two is clear.');
});

test('HumanStateEngine does not proactively search or answer without user input by default', () => {
  const state = new HumanStateEngine();
  assert.equal(state.proactiveEnabled, false);
  state.lastInteractionAt = Date.now() - 120_000;
  state.lastProactiveAt = Date.now() - 120_000;
  state.boredom = 0.9;
  assert.equal(state.shouldActProactively(), null);
});

test('HumanAgent keeps topic continuity for "give me more image" and follow-up conversation', async () => {
  const agent = new HumanAgent();

  // 1. User asks for Sadie Sink images
  const first = await agent.receiveUserMessage('give me sadie sink images');
  assert.equal(first.plan.actions[0]?.type, 'fetch_image');
  assert.equal(first.plan.actions[0]?.query.toLowerCase(), 'sadie sink');
  await agent.actionQueue;

  assert.ok(agent.frontImages.length >= 1);
  const firstUrl = agent.frontImages[0].url;

  // 2. User asks "give me more image" -> keeps "sadie sink" (not "more") and returns a non-duplicate HD image
  const more = await agent.receiveUserMessage('give me more image');
  assert.equal(more.plan.actions[0]?.type, 'fetch_image');
  assert.equal(more.plan.actions[0]?.query.toLowerCase(), 'sadie sink');
  assert.equal(more.plan.actions[0]?.isMore, true);
  await agent.actionQueue;

  assert.ok(agent.frontImages.length >= 1);
  assert.notEqual(agent.frontImages[0].url, firstUrl, 'More images should not repeat previously shown URL');
  assert.ok(agent.dockedImages.some((i) => i.url === firstUrl), 'Previous image should dock under screen on the left');

  // 3. Pronoun follow-up "what about her movies?" resolves to "sadie sink"
  const brain = new BrainAdapter();
  const followUpPlan = brain.heuristicPlan({
    userMessage: 'her movies',
    stateSnapshot: agent.state.getSnapshot(),
    memories: { episodic: [], semantic: [] },
    topicContext: agent.topicContext,
  });
  assert.equal(followUpPlan.actions[0]?.type, 'lookup_knowledge');
  assert.ok(followUpPlan.actions[0]?.query.toLowerCase().includes('sadie sink'));

  // 4. Casual follow-up stays on the same topic ("sadie sink")
  const casualSameTopic = brain.heuristicPlan({
    userMessage: 'yeah she is awesome',
    stateSnapshot: agent.state.getSnapshot(),
    memories: { episodic: [], semantic: [] },
    topicContext: agent.topicContext,
  });
  assert.ok(casualSameTopic.reply.toLowerCase().includes('sadie sink'));

  agent.stopLoop();
});

test('extractRequestedCount and BrainAdapter honor requested count and default to 1', async () => {
  const brain = new BrainAdapter();
  const stateSnapshot = new HumanStateEngine().getSnapshot();
  const memories = { episodic: [], semantic: [] };

  // 1. No number mentioned -> defaults to 1
  const oneImgPlan = brain.heuristicPlan({ userMessage: 'give me sadie sink image', stateSnapshot, memories });
  assert.equal(oneImgPlan.actions[0]?.type, 'fetch_image');
  assert.equal(oneImgPlan.actions[0]?.count, 1);
  const oneImgRes = await searchImages('sadie sink', { limit: 1, useNetwork: false });
  assert.equal(oneImgRes.images.length, 1);

  // 2. Explicit 10 images -> returns 10
  const tenImgPlan = brain.heuristicPlan({ userMessage: 'give me 10 sadie sink images', stateSnapshot, memories });
  assert.equal(tenImgPlan.actions[0]?.type, 'fetch_image');
  assert.equal(tenImgPlan.actions[0]?.count, 10);
  assert.equal(tenImgPlan.actions[0]?.query.toLowerCase(), 'sadie sink');
  const tenImgRes = await searchImages('sadie sink', { limit: 10, useNetwork: false });
  assert.equal(tenImgRes.images.length, 10);

  // 3. "give me 10 bangladesh location" -> count 10, aspect places
  const locPlan = brain.heuristicPlan({ userMessage: 'give me 10 bangladesh location', stateSnapshot, memories });
  assert.equal(locPlan.actions[0]?.type, 'lookup_knowledge');
  assert.equal(locPlan.actions[0]?.count, 10);
  const parsedLoc = parseKnowledgeQuery('give me 10 bangladesh location');
  assert.equal(parsedLoc.count, 10);
  assert.equal(parsedLoc.aspect, 'places');
  assert.equal(parsedLoc.subject.toLowerCase(), 'bangladesh');

  // 4. "suggest me 10 best heooro movies" -> count 10, typo normalized to horror
  const moviePlan = brain.heuristicPlan({ userMessage: 'suggest me 10 best heooro movies', stateSnapshot, memories });
  assert.equal(moviePlan.actions[0]?.type, 'lookup_knowledge');
  assert.equal(moviePlan.actions[0]?.count, 10);
  const parsedMov = parseKnowledgeQuery('suggest me 10 best heooro movies');
  assert.equal(parsedMov.count, 10);
  assert.equal(parsedMov.aspect, 'movies');
  assert.ok(parsedMov.subject.toLowerCase().includes('horror'));

  // 5. No number in suggestion -> default 1
  const singleSuggest = extractRequestedCount('suggest me best horror movie', 1);
  assert.equal(singleSuggest.count, 1);

  // 6. "give me 10 more" and "10 more" after an image stay on fetch_image with same topic & count=10
  const ctx = { topic: 'sadie sink', kind: 'image' };
  const tenMorePlan = brain.heuristicPlan({ userMessage: 'give me 10 more', stateSnapshot, memories, topicContext: ctx });
  assert.equal(tenMorePlan.actions[0]?.type, 'fetch_image');
  assert.equal(tenMorePlan.actions[0]?.query.toLowerCase(), 'sadie sink');
  assert.equal(tenMorePlan.actions[0]?.count, 10);
  assert.equal(tenMorePlan.actions[0]?.isMore, true);

  const bareTenMore = brain.heuristicPlan({ userMessage: '10 more', stateSnapshot, memories, topicContext: ctx });
  assert.equal(bareTenMore.actions[0]?.type, 'fetch_image');
  assert.equal(bareTenMore.actions[0]?.query.toLowerCase(), 'sadie sink');
  assert.equal(bareTenMore.actions[0]?.count, 10);
});

test('Multi-chat isolation: creating new chat and deleting a chat removes only that chat notes & memories', async () => {
  const agent = new HumanAgent();
  const chat1Id = agent.chatStore.activeChatId;

  // Populate Chat 1 with memory, note, and message
  await agent.receiveUserMessage('Hi, my name is Sam and I really like astronomy');
  agent.browser.addNote({ title: 'Chat 1 Note', body: 'Astronomy observations', author: 'User' });
  agent.syncActiveSession();

  assert.ok(agent.memory.semantic.some((s) => s.value.includes('Sam')));
  assert.equal(agent.browser.notes.length, 1);

  // Create Chat 2 -> starts empty, Chat 1 untouched
  const chat2 = agent.createNewChat();
  assert.notEqual(chat2.id, chat1Id);
  assert.equal(agent.chatHistory.length, 0);
  assert.equal(agent.browser.notes.length, 0);
  assert.equal(agent.memory.semantic.length, 0);

  // Populate Chat 2
  await agent.receiveUserMessage('Hi, my name is Leo');
  agent.browser.addNote({ title: 'Chat 2 Note', body: 'Temporary note', author: 'User' });
  agent.syncActiveSession();
  assert.ok(agent.memory.semantic.some((s) => s.value.includes('Leo')));

  // Delete Chat 2 -> Chat 2 messages/notes/memories gone; Chat 1 memories & notes remain intact
  const delRes = agent.deleteChat(chat2.id);
  assert.equal(delRes.deleted, true);
  assert.equal(agent.chatStore.activeChatId, chat1Id);
  assert.ok(agent.memory.semantic.some((s) => s.value.includes('Sam')), 'Previous chat memory should remain');
  assert.equal(agent.memory.semantic.some((s) => s.value.includes('Leo')), false, 'Deleted chat memory should be gone');
  assert.ok(agent.browser.notes.some((n) => n.title === 'Chat 1 Note'));
  assert.equal(agent.browser.notes.some((n) => n.title === 'Chat 2 Note'), false);

  agent.stopLoop();
});

test('Image download helpers & REST endpoints support single-image download and ZIP batch download', async () => {
  const svgUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="120" height="80" fill="#22d3ee"/></svg>',
  )}`;
  const decoded = decodeDataImageUri(svgUri);
  assert.equal(decoded.contentType, 'image/svg+xml');
  assert.equal(decoded.ext, '.svg');
  assert.ok(decoded.buffer.toString('utf8').includes('<svg'));

  await assert.rejects(() => fetchImageBuffer('ftp://example.com/test.png'), /http\(s\)|data:image/i);

  const zipBuf = createZipBuffer([
    { name: '01_sample.svg', buffer: decoded.buffer },
    { name: '02_second.txt', buffer: Buffer.from('hello') },
  ]);
  assert.equal(zipBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
  assert.ok(zipBuf.includes(Buffer.from('01_sample.svg')));
  assert.ok(zipBuf.includes(Buffer.from('02_second.txt')));

  const { app, agent } = createServerApp();
  const server = app.listen(0);
  const { port } = server.address();
  try {
    const base = `http://127.0.0.1:${port}`;
    const singleRes = await fetch(
      `${base}/api/image/download?url=${encodeURIComponent(svgUri)}&filename=tree_photo`,
    );
    assert.equal(singleRes.status, 200);
    assert.match(singleRes.headers.get('content-disposition') || '', /attachment; filename="tree_photo\.svg"/);
    const singleBody = await singleRes.text();
    assert.ok(singleBody.includes('<svg'));

    const zipRes = await fetch(`${base}/api/images/download-zip`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        zipName: 'tree-pack',
        images: [
          { title: 'Tree One', url: svgUri },
          { title: 'Tree Two', url: svgUri },
        ],
      }),
    });
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    assert.match(zipRes.headers.get('content-disposition') || '', /attachment; filename="tree-pack\.zip"/);
    const zipArrayBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipArrayBuf.subarray(0, 4).toString('binary'), 'PK\x03\x04');
    assert.ok(zipArrayBuf.includes(Buffer.from('01_Tree_One.svg')));
    assert.ok(zipArrayBuf.includes(Buffer.from('02_Tree_Two.svg')));
  } finally {
    agent.stopLoop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Spell-mistake tolerance & multilingual understanding work seamlessly across commands and dialogs', async () => {
  const brain = new BrainAdapter();
  const stateSnapshot = new HumanStateEngine().getSnapshot();
  const memories = { episodic: [], semantic: [] };

  // 1. Heavy English spelling mistakes -> still understood cleanly
  const misspelledImgPlan = brain.heuristicPlan({
    userMessage: 'gim me 5 sadie sinnk imges',
    stateSnapshot,
    memories,
  });
  assert.equal(misspelledImgPlan.actions[0]?.type, 'fetch_image');
  assert.equal(misspelledImgPlan.actions[0]?.count, 5);
  assert.equal(misspelledImgPlan.actions[0]?.query.toLowerCase(), 'sadie sink');

  const misspelledResearchPlan = brain.heuristicPlan({
    userMessage: 'resarch papper',
    stateSnapshot,
    memories,
  });
  assert.equal(misspelledResearchPlan.confirmResearchHelp, true);

  const misspelledWeatherPlan = brain.heuristicPlan({
    userMessage: 'whats the wheather in dhaka tody?',
    stateSnapshot,
    memories,
  });
  assert.equal(misspelledWeatherPlan.actions[0]?.type, 'lookup_knowledge');
  const parsedWx = parseKnowledgeQuery('whats the wheather in dhaka tody?');
  assert.equal(parsedWx.aspect, 'weather');
  assert.equal(parsedWx.subject.toLowerCase(), 'dhaka');

  const misspelledListPlan = brain.heuristicPlan({
    userMessage: 'sugest me 4 heooro moives',
    stateSnapshot,
    memories,
  });
  assert.equal(misspelledListPlan.actions[0]?.type, 'lookup_knowledge');
  assert.equal(misspelledListPlan.actions[0]?.count, 4);

  // 2. Multilingual inputs (Bangla, Hindi, Spanish, Arabic) + Unicode digits
  assert.equal(extractNumberValue('৫'), 5);
  assert.equal(extractNumberValue('five'), 5);

  const banglaImgPlan = brain.heuristicPlan({
    userMessage: 'সাদিয়া সিংক ৫টি ছবি দাও',
    stateSnapshot,
    memories,
  });
  assert.equal(banglaImgPlan.actions[0]?.type, 'fetch_image');
  assert.equal(banglaImgPlan.actions[0]?.count, 5);

  const banglishTreePlan = brain.heuristicPlan({
    userMessage: 'Amake gacher chobi daw',
    stateSnapshot,
    memories,
  });
  assert.equal(banglishTreePlan.actions[0]?.type, 'fetch_image');
  assert.equal(banglishTreePlan.actions[0]?.query.toLowerCase(), 'tree');
  assert.equal(banglishTreePlan.actions[0]?.count, 1);

  const terrTypoPlan = brain.heuristicPlan({
    userMessage: 'want terr image',
    stateSnapshot,
    memories,
  });
  assert.equal(terrTypoPlan.actions[0]?.type, 'fetch_image');
  assert.equal(terrTypoPlan.actions[0]?.query.toLowerCase(), 'tree');

  const spanishImgPlan = brain.heuristicPlan({
    userMessage: 'dame 3 fotos de árboles',
    stateSnapshot,
    memories,
  });
  assert.equal(spanishImgPlan.actions[0]?.type, 'fetch_image');
  assert.equal(spanishImgPlan.actions[0]?.count, 3);

  const arabicResearchPlan = brain.heuristicPlan({
    userMessage: 'ورقة بحثية',
    stateSnapshot,
    memories,
  });
  assert.equal(arabicResearchPlan.confirmResearchHelp, true);

  const hindiWeatherPlan = brain.heuristicPlan({
    userMessage: 'दिल्ली मौसम',
    stateSnapshot,
    memories,
  });
  assert.equal(hindiWeatherPlan.actions[0]?.type, 'lookup_knowledge');

  // 3. Misspelled confirmation ("confrim") & Unicode count ("৫") in HumanAgent research dialog (offline-safe)
  const prevOffline = process.env.VIEWLIKE_OFFLINE;
  process.env.VIEWLIKE_OFFLINE = '1';
  const agent = new HumanAgent();
  try {
    await agent.receiveUserMessage('resarch papper');
    assert.equal(agent.researchDialog?.step, 'confirm_help');

    const conf = await agent.receiveUserMessage('confrim');
    assert.equal(agent.researchDialog?.step, 'awaiting_topic');
    assert.ok(conf.reply.text.toLowerCase().includes('topic'));

    await agent.receiveUserMessage('deep learning CNN');
    assert.equal(agent.researchDialog?.step, 'awaiting_count');

    const cntRes = await agent.receiveUserMessage('৫');
    assert.equal(cntRes.startedResearch?.count, 5);
    assert.ok(normalizeUserIntentText('পাঁচ').includes('পাঁচ'));
  } finally {
    agent.stopLoop();
    if (prevOffline === undefined) delete process.env.VIEWLIKE_OFFLINE;
    else process.env.VIEWLIKE_OFFLINE = prevOffline;
  }
});
