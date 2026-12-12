import EventEmitter from 'node:events';
import path from 'node:path';
import { HumanStateEngine } from './humanState.js';
import { MemoryStore } from './memoryStore.js';
import { VirtualBrowser } from './virtualBrowser.js';
import { BrainAdapter } from './brainAdapter.js';
import { ChatStore } from './chatStore.js';
import { searchAcademicPapers } from './researchService.js';
import { searchImages } from './imageService.js';
import { lookupKnowledge, parseKnowledgeQuery } from './knowledgeService.js';
import {
  extractNumberValue,
  localizeReplyText,
  understandUserInput,
} from './languageService.js';
import {
  calculateReadingDelayMs,
  generateHumanMousePath,
  generateHumanTypingPlan,
  sleep,
} from './motorEngine.js';

const CURIOUS_TOPICS = [
  'human cognition',
  'solar panels',
  'space habitats',
  'ultradian rhythms',
];

/**
 * Central Autonomous Human Agent Orchestrator
 */
export class HumanAgent extends EventEmitter {
  constructor({ dataDir } = {}) {
    super();
    this.state = new HumanStateEngine();
    this.memory = new MemoryStore(dataDir ? path.join(dataDir, 'memory.json') : null);
    this.browser = new VirtualBrowser({
      notesFilePath: dataDir ? path.join(dataDir, 'notes.json') : null,
    });
    this.brain = new BrainAdapter();

    this.thoughts = [];
    this.chatStore = new ChatStore(dataDir ? path.join(dataDir, 'chats.json') : null);
    this.chatHistory = [];
    this.pendingResearch = null; // { topic } when awaiting paper count (1-10)
    this.researchDialog = null;  // null | { step: 'confirm_help' | 'awaiting_topic' | 'awaiting_count', topic? }
    this.topicContext = { topic: null, kind: null, shownImageUrls: [], imagePage: 0 };
    this.frontImages = [];
    this.dockedImages = [];
    this.lastUserLanguage = 'en';

    this.hydrateFromSession(this.chatStore.getActiveSession());

    this.actionQueue = Promise.resolve();
    this.isExecuting = false;
    this.abortFlag = false;
    this.tickTimer = null;
  }

  startLoop() {
    if (this.tickTimer) return;
    this.tickTimer = setInterval(() => {
      this.state.tick(2);
      this.broadcastState();

      if (!this.isExecuting) {
        const proactive = this.state.shouldActProactively();
        if (proactive) {
          this.handleProactiveTrigger(proactive);
        }
      }
    }, 2000);
  }

  stopLoop() {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  addThought(text, category = 'inner') {
    const entry = {
      id: `th_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      text,
      category,
      mood: this.state.getMood(),
      timestamp: new Date().toISOString(),
    };
    this.thoughts.unshift(entry);
    if (this.thoughts.length > 50) this.thoughts.pop();
    this.emit('thought', entry);
    return entry;
  }

  addChatMessage(sender, text, extra = {}) {
    const entry = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender, // 'user' | 'human'
      text,
      mood: this.state.getMood(),
      timestamp: new Date().toISOString(),
      ...extra,
    };
    this.chatHistory.push(entry);
    if (this.chatHistory.length > 100) this.chatHistory.shift();
    this.syncActiveSession();
    this.emit('chat', entry);
    return entry;
  }

  hydrateFromSession(session) {
    if (!session) return;
    this.chatHistory = Array.isArray(session.messages) ? [...session.messages] : [];
    this.memory.replaceAll(session.memories || { episodic: [], semantic: [] });
    this.browser.replaceNotes(session.notes || []);
    this.browser.replaceReviewedPapers(session.reviewedPapers || []);
    this.topicContext = session.topicContext
      ? { ...session.topicContext }
      : { topic: null, kind: null, shownImageUrls: [], imagePage: 0 };
    this.frontImages = Array.isArray(session.frontImages) ? [...session.frontImages] : [];
    this.dockedImages = Array.isArray(session.dockedImages) ? [...session.dockedImages] : [];
    this.pendingResearch = session.pendingResearch || null;
    this.researchDialog = session.researchDialog || null;
  }

  dockFrontImagesToLeft() {
    if (!Array.isArray(this.frontImages) || this.frontImages.length === 0) return false;
    const seen = new Set(this.dockedImages.map((i) => i.url));
    const additions = this.frontImages.filter((i) => i.url && !seen.has(i.url));
    this.dockedImages = [...additions, ...this.dockedImages].slice(0, 30);
    this.frontImages = [];
    this.broadcastState();
    return true;
  }

  syncActiveSession() {
    if (!this.chatStore) return;
    this.chatStore.updateActiveSession({
      messages: this.chatHistory,
      memories: {
        episodic: this.memory.episodic,
        semantic: this.memory.semantic,
      },
      notes: this.browser.notes,
      reviewedPapers: this.browser.reviewedPapers,
      frontImages: this.frontImages,
      dockedImages: this.dockedImages,
      topicContext: this.topicContext,
      pendingResearch: this.pendingResearch,
      researchDialog: this.researchDialog,
    });
  }

  createNewChat() {
    this.syncActiveSession();
    this.abortFlag = true;
    this.state.currentTask = null;
    this.state.activity = 'awake_idle';
    const session = this.chatStore.createNewSession('New Chat');
    this.hydrateFromSession(session);
    this.addThought('Started a fresh chat session.', 'system');
    this.broadcastState();
    return session;
  }

  selectChat(chatId) {
    this.syncActiveSession();
    this.abortFlag = true;
    this.state.currentTask = null;
    this.state.activity = 'awake_idle';
    const session = this.chatStore.selectSession(chatId);
    if (!session) return null;
    this.hydrateFromSession(session);
    this.broadcastState();
    return session;
  }

  deleteChat(chatId) {
    this.syncActiveSession();
    const targetId = chatId || this.chatStore.activeChatId;
    const isDeletingActive = targetId === this.chatStore.activeChatId;
    if (isDeletingActive) {
      this.abortFlag = true;
      this.state.currentTask = null;
      this.state.activity = 'awake_idle';
    }
    const result = this.chatStore.deleteSession(targetId);
    if (result.deleted && isDeletingActive) {
      this.hydrateFromSession(result.activeSession);
    }
    this.addThought('Deleted conversation along with its notes and memories.', 'system');
    this.broadcastState();
    return result;
  }

  broadcastState() {
    this.syncActiveSession();
    this.emit('snapshot', this.getFullSnapshot());
  }

  getFullSnapshot() {
    return {
      human: this.state.getSnapshot(),
      browser: this.browser.getSnapshot(),
      brain: this.brain.getPublicConfig(),
      memories: this.memory.getAll(),
      thoughts: this.thoughts.slice(0, 25),
      chat: this.chatHistory.slice(-40),
      chats: this.chatStore.getSummaryList(),
      activeChatId: this.chatStore.activeChatId,
      frontImages: this.frontImages,
      dockedImages: this.dockedImages,
      pendingResearch: this.pendingResearch,
      researchDialog: this.researchDialog,
    };
  }

  /**
   * Handle a message or task request from the user
   */
  async receiveUserMessage(text) {
    const clean = String(text || '').trim();
    if (!clean) return null;

    this.addChatMessage('user', clean);
    this.state.applyEvent('user_message', 1);
    this.memory.extractFactsFromText(clean);
    this.state.activity = 'thinking';
    this.broadcastState();

    const understood = await understandUserInput(clean);
    const normalizedClean = understood.normalizedText || clean;
    this.lastUserLanguage = understood.detectedLang || 'en';
    const userLang = this.lastUserLanguage;

    // Multi-turn conversational research flow
    if (this.researchDialog?.step === 'confirm_help') {
      if (/^(yes|confirm|confirmed|yeah|yep|yup|sure|ok|okay|please|y|of course|definitely)\b/i.test(normalizedClean)) {
        this.researchDialog = { step: 'awaiting_topic' };
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText(
          'Awesome! What research topic would you like me to look into?',
          userLang
        );
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, researchDialog: this.researchDialog };
      }

      if (/^(no|nope|nah|not now|n|cancel|nevermind)\b/i.test(normalizedClean)) {
        this.researchDialog = null;
        this.pendingResearch = null;
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText('Tell me how can I help you?', userLang);
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, researchDialog: null };
      }

      // If they answered with something else, gently ask yes/confirm or no
      this.state.activity = 'awake_idle';
      const replyText = await localizeReplyText(
        'Just say yes or confirm if you want me to help you for research, or no if you need something else!',
        userLang
      );
      const replyMsg = this.addChatMessage('human', replyText);
      this.broadcastState();
      return { reply: replyMsg, researchDialog: this.researchDialog };
    }

    if (this.researchDialog?.step === 'awaiting_topic') {
      if (/^(cancel|stop|nevermind|no)$/i.test(normalizedClean)) {
        this.researchDialog = null;
        this.pendingResearch = null;
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText('Tell me how can I help you?', userLang);
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, cancelled: true };
      }

      const topic = normalizedClean.replace(/[.!?]+$/, '');
      this.pendingResearch = { topic };
      this.researchDialog = { step: 'awaiting_count', topic };
      this.state.activity = 'awake_idle';
      this.addThought(`Got research topic "${topic}". Asking how many papers (1-10) to review.`, 'reasoning');
      const replyText = await localizeReplyText(
        `Got it — "${topic}" sounds interesting. How many papers you want me to review? (Minimum 1, maximum 10)`,
        userLang
      );
      const replyMsg = this.addChatMessage('human', replyText);
      this.broadcastState();
      return { reply: replyMsg, awaitingCount: true, topic };
    }

    // If awaiting paper count (1-10) for a pending research topic
    if (this.pendingResearch || this.researchDialog?.step === 'awaiting_count') {
      if (/^(cancel|stop|nevermind|no)$/i.test(normalizedClean)) {
        this.pendingResearch = null;
        this.researchDialog = null;
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText('Okay, no problem. Tell me how can I help you?', userLang);
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, cancelled: true };
      }

      const count = extractNumberValue(normalizedClean);
      if (count === null) {
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText(
          'Please enter a number between 1 and 10 (minimum 1, maximum 10). How many papers you want me to review?',
          userLang
        );
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, awaitingCount: true };
      }

      if (Number.isNaN(count) || count < 1 || count > 10) {
        this.state.activity = 'awake_idle';
        const replyText = await localizeReplyText(
          'Minimum is 1 and maximum is 10 papers. Please enter a number from 1 to 10.',
          userLang
        );
        const replyMsg = this.addChatMessage('human', replyText);
        this.broadcastState();
        return { reply: replyMsg, awaitingCount: true };
      }

      const topic = this.pendingResearch?.topic || this.researchDialog?.topic;
      this.pendingResearch = null;
      this.researchDialog = null;
      this.addThought(`Starting search on "${topic}" to review ${count} unreviewed paper(s).`, 'reasoning');
      const replyText = await localizeReplyText(
        `Searching for "${topic}" and reviewing ${count} new paper${count > 1 ? 's' : ''} (skipping any already-reviewed papers).`,
        userLang
      );
      const replyMsg = this.addChatMessage('human', replyText);
      this.enqueueActions(
        [
          { type: 'search_and_read', query: topic, paperCount: count, saveStructuredNotes: true },
          { type: 'save_article_to_notes' },
        ],
        `Research (${count} papers): ${topic}`
      );
      this.broadcastState();
      return { reply: replyMsg, startedResearch: { topic, count } };
    }

    const memories = this.memory.recall(normalizedClean, 6);
    const plan = await this.brain.thinkAndPlan({
      userMessage: this.brain.provider === 'heuristic' ? normalizedClean : clean,
      stateSnapshot: this.state.getSnapshot(),
      memories,
      browserSnapshot: this.browser.getSnapshot(),
      recentChat: this.chatHistory.slice(-8),
      topicContext: this.topicContext,
    });

    this.addThought(plan.thought, 'reasoning');

    if (plan.nextTopic?.topic) {
      const sameTopic =
        this.topicContext.topic &&
        this.topicContext.topic.toLowerCase() === plan.nextTopic.topic.toLowerCase();
      this.topicContext = {
        topic: plan.nextTopic.topic,
        kind: plan.nextTopic.kind || this.topicContext.kind,
        shownImageUrls: sameTopic ? this.topicContext.shownImageUrls : [],
        imagePage: sameTopic ? this.topicContext.imagePage : 0,
      };
    }

    if (plan.confirmResearchHelp) {
      this.researchDialog = { step: 'confirm_help' };
    } else if (plan.askResearchTopic) {
      this.pendingResearch = { topic: plan.askResearchTopic };
      this.researchDialog = { step: 'awaiting_count', topic: plan.askResearchTopic };
    }

    // Simulate natural human reading/formulation pause before replying
    await sleep(320 + Math.random() * 420);
    const localizedPlanReply =
      this.brain.provider === 'heuristic'
        ? await localizeReplyText(plan.reply, userLang)
        : plan.reply;
    const replyMsg = this.addChatMessage('human', localizedPlanReply);

    if (plan.actions && plan.actions.length > 0) {
      this.enqueueActions(plan.actions, normalizedClean);
    } else {
      this.state.activity = 'awake_idle';
      this.memory.addEpisode({
        type: 'conversation',
        summary: `Chatted with user about "${clean.slice(0, 60)}".`,
        mood: this.state.getMood(),
        salience: 0.45,
        tags: ['chat'],
      });
      this.broadcastState();
    }

    return { reply: replyMsg, plan };
  }

  enqueueActions(actions, goalDescription = 'Autonomous task') {
    this.actionQueue = this.actionQueue
      .then(() => this.runActionSequence(actions, goalDescription))
      .catch((err) => {
        this.state.applyEvent('task_error', 1);
        this.addThought(`Ran into a snag: ${err.message}`, 'error');
        this.state.activity = 'awake_idle';
        this.state.currentTask = null;
        this.isExecuting = false;
        this.broadcastState();
      });
  }

  async runActionSequence(actions, goalDescription) {
    this.isExecuting = true;
    this.abortFlag = false;
    this.state.currentTask = goalDescription;
    this.state.applyEvent('task_started', 1);
    this.broadcastState();

    try {
      for (const action of actions) {
        if (this.abortFlag) break;
        await this.executeSingleAction(action);
      }
      if (!this.abortFlag) {
        this.state.applyEvent('task_success', 1);
        this.memory.addEpisode({
          type: 'task_completed',
          summary: `Completed: ${goalDescription.slice(0, 80)}`,
          mood: this.state.getMood(),
          salience: 0.72,
          tags: ['task', 'browser'],
        });
      }
    } finally {
      if (this.state.activity !== 'resting' && this.state.activity !== 'sleeping') {
        this.state.activity = 'awake_idle';
      }
      this.state.currentTask = null;
      this.isExecuting = false;
      this.broadcastState();
    }
  }

  async executeSingleAction(action) {
    switch (action.type) {
      case 'fetch_image':
        await this.actFetchImage(action.query || this.topicContext.topic || 'beautiful tree', {
          count: action.count || 1,
          isMore: Boolean(action.isMore),
        });
        break;
      case 'lookup_knowledge':
        await this.actLookupKnowledge(action.query || '', {
          count: action.count || 1,
        });
        break;
      case 'google_search':
        await this.actGoogleSearch(action.query || 'weather today');
        break;
      case 'search_and_read':
        await this.actSearchAndRead(action.query || 'solar panels', {
          paperCount: action.paperCount || 1,
          saveStructuredNotes: Boolean(action.saveStructuredNotes),
        });
        break;
      case 'save_article_to_notes':
        await this.actSaveArticleToNotes();
        break;
      case 'write_note':
        await this.actWriteNote(action.title || 'Quick Note', action.body || '');
        break;
      case 'add_task':
        await this.actAddTask(action.text || 'Follow up item');
        break;
      case 'write_journal':
        await this.actWriteJournal(action.text || 'Reflecting on my day.');
        break;
      case 'take_rest':
        await this.actTakeRest();
        break;
    }
  }

  /**
   * Move mouse smoothly along a human Bezier trajectory and optionally click
   */
  async humanMoveAndClick(elementId) {
    const target = this.browser.getElementCenter(elementId);
    if (!target) return false;

    this.state.activity = 'moving_mouse';
    const modifiers = this.state.getBehaviorModifiers();
    const path = generateHumanMousePath(
      this.browser.cursor.x,
      this.browser.cursor.y,
      target.x,
      target.y,
      modifiers
    );

    for (const pt of path) {
      if (this.abortFlag) return false;
      this.browser.setCursor(pt.x, pt.y, false);
      this.emit('browser', this.browser.getSnapshot());
      await sleep(pt.dt);
    }

    // Hover hesitation before clicking
    await sleep(90 + Math.random() * 140);
    this.browser.setCursor(target.x, target.y, true);
    this.browser.clickElement(elementId);
    this.emit('browser', this.browser.getSnapshot());
    await sleep(110);
    this.browser.setCursor(target.x, target.y, false);
    this.emit('browser', this.browser.getSnapshot());
    return true;
  }

  /**
   * Type text character-by-character with realistic human rhythm and self-corrected typos
   */
  async humanType(elementId, text) {
    await this.humanMoveAndClick(elementId);
    this.browser.clearFocusedField();
    this.state.activity = 'typing';
    this.broadcastState();

    const modifiers = this.state.getBehaviorModifiers();
    const plan = generateHumanTypingPlan(text, modifiers);

    for (const step of plan) {
      if (this.abortFlag) return;
      await sleep(step.delayMs);
      this.browser.applyKeystroke(step);
      this.emit('browser', this.browser.getSnapshot());
    }
  }

  async actFetchImage(query, { count = 1, isMore = false } = {}) {
    const requestedCount = Math.max(1, Math.min(25, Number(count) || 1));
    const cleanQuery = String(query || this.topicContext.topic || 'beautiful nature').trim();
    const sameTopic =
      this.topicContext.topic &&
      this.topicContext.topic.toLowerCase() === cleanQuery.toLowerCase();

    if (!sameTopic) {
      this.topicContext = {
        topic: cleanQuery,
        kind: 'image',
        shownImageUrls: [],
        imagePage: 0,
      };
    } else if (isMore) {
      this.topicContext.imagePage += 1;
      this.topicContext.kind = 'image';
    }

    // Move any previous front images down under the screen on the left so user watches typing/mouse/search
    this.dockFrontImagesToLeft();

    this.addThought(`Searching for ${requestedCount} latest HD "${cleanQuery}" image(s) to display at the front screen.`, 'action');
    await this.humanMoveAndClick('tab:tab-1');
    if (this.browser.getActiveTab().url.startsWith('browser://article/')) {
      await this.humanMoveAndClick('backToSearch');
    }

    await this.humanType('searchInput', cleanQuery);
    await sleep(160 + Math.random() * 120);
    await this.humanMoveAndClick('searchBtn');

    const imgData = await searchImages(cleanQuery, {
      limit: requestedCount,
      excludeUrls: this.topicContext.shownImageUrls,
      pageOffset: this.topicContext.imagePage,
    });

    for (const img of imgData.images) {
      if (img.url && !this.topicContext.shownImageUrls.includes(img.url)) {
        this.topicContext.shownImageUrls.push(img.url);
      }
    }

    this.browser.setImageSearchResults(cleanQuery, imgData);
    this.frontImages = imgData.images;
    this.emit('browser', this.browser.getSnapshot());
    this.state.activity = 'reading';
    this.broadcastState();
    await sleep(320);

    const fetchMsg = await localizeReplyText(
      `Here ${imgData.images.length > 1 ? `are ${imgData.images.length}` : 'is'} ${isMore ? 'more ' : ''}HD ${
        imgData.images.length > 1 ? 'images' : 'image'
      } of "${cleanQuery}" — shown on the front screen!`,
      this.lastUserLanguage
    );
    this.addChatMessage('human', fetchMsg);
    this.state.applyEvent('discovery', 0.6);
    this.broadcastState();
  }

  async actLookupKnowledge(query, { count = 1 } = {}) {
    this.dockFrontImagesToLeft();
    const parsed = parseKnowledgeQuery(query);
    const requestedCount = Math.max(1, Math.min(25, Number(count) || parsed.count || 1));
    this.addThought(`Looking up "${parsed.subject}" (${requestedCount} item(s)) for the user.`, 'action');
    await this.humanMoveAndClick('tab:tab-1');
    if (this.browser.getActiveTab().url.startsWith('browser://article/')) {
      await this.humanMoveAndClick('backToSearch');
    }

    await this.humanType('searchInput', parsed.subject || query);
    await sleep(160 + Math.random() * 120);
    await this.humanMoveAndClick('searchBtn');

    const result = await lookupKnowledge(query, { count: requestedCount });
    const resolvedTopic = result.subject || parsed.subject || query;
    const sameTopic =
      this.topicContext.topic &&
      this.topicContext.topic.toLowerCase() === resolvedTopic.toLowerCase();
    this.topicContext = {
      topic: resolvedTopic,
      kind: 'knowledge',
      shownImageUrls: sameTopic ? this.topicContext.shownImageUrls : [],
      imagePage: sameTopic ? this.topicContext.imagePage : 0,
    };
    this.browser.setKnowledgeResult(result);
    this.emit('browser', this.browser.getSnapshot());
    this.state.activity = 'reading';
    this.broadcastState();
    await sleep(320);

    const first = this.browser.searchResults[0];
    if (first) {
      await this.humanMoveAndClick(`result:${first.id}`);
    }

    if (result.found) {
      const parts = [];
      if (result.summary) {
        parts.push(result.summary);
      }
      if (result.items.length > 0) {
        const heading = result.sectionTitle
          ? `${result.subject} — ${result.sectionTitle}:`
          : `${result.subject}:`;
        parts.push(`${heading}\n${result.items.map((item, i) => `${i + 1}. ${item}`).join('\n')}`);
      }
      const localizedKnowledge = await localizeReplyText(parts.join('\n\n'), this.lastUserLanguage);
      this.addChatMessage('human', localizedKnowledge);
      this.state.applyEvent('discovery', 0.7);
    } else {
      const offlineMsg = await localizeReplyText(
        `I couldn't reach Wikipedia/web lookup right now, so I set up a Google Search for "${query}" in the browser viewport — click "Google Search ↗" there to open it directly!`,
        this.lastUserLanguage
      );
      this.addChatMessage('human', offlineMsg);
    }
    this.broadcastState();
  }

  async actGoogleSearch(query) {
    this.dockFrontImagesToLeft();
    this.addThought(`Opening browser to search Google for "${query}".`, 'action');
    await this.humanMoveAndClick('tab:tab-1');
    if (this.browser.getActiveTab().url.startsWith('browser://article/')) {
      await this.humanMoveAndClick('backToSearch');
    }

    await this.humanType('searchInput', query);
    await sleep(180 + Math.random() * 140);
    await this.humanMoveAndClick('searchBtn');

    this.browser.setGoogleSearchResults(query);
    this.emit('browser', this.browser.getSnapshot());
    this.state.activity = 'reading';
    this.broadcastState();
    await sleep(500);

    const first = this.browser.searchResults[0];
    if (first) {
      await this.humanMoveAndClick(`result:${first.id}`);
    }
    const googleReply = await localizeReplyText(
      `I searched Google for "${query}". You can click "Open Paper Site ↗" or "Google Web Search ↗" in the browser viewport to open it directly on Google!`,
      this.lastUserLanguage
    );
    this.addChatMessage('human', googleReply);
    this.broadcastState();
  }

  async actSearchAndRead(query, { paperCount = 1, saveStructuredNotes = true } = {}) {
    this.dockFrontImagesToLeft();
    const count = Math.max(1, Math.min(10, Number(paperCount) || 1));
    this.addThought(`Searching academic databases & Google Scholar links for "${query}" (${count} paper(s)).`, 'action');
    await this.humanMoveAndClick('tab:tab-1');
    if (this.browser.getActiveTab().url.startsWith('browser://article/')) {
      await this.humanMoveAndClick('backToSearch');
    }

    await this.humanType('searchInput', query);
    await sleep(180 + Math.random() * 160);
    await this.humanMoveAndClick('searchBtn');

    // Exclude any already-reviewed papers so we never review the same paper twice
    const { excludeUrls, excludeTitles } = this.browser.getReviewedSets();
    const researchData = await searchAcademicPapers(query, {
      limit: count,
      excludeUrls,
      excludeTitles,
    });
    this.browser.setResearchResults(query, researchData);
    this.emit('browser', this.browser.getSnapshot());

    if (researchData.skippedCount > 0) {
      this.addThought(
        `Skipped ${researchData.skippedCount} already-reviewed paper(s) and found ${researchData.papers.length} new paper(s).`,
        'reasoning'
      );
    } else {
      const srcLabel =
        researchData.liveSources.length > 0
          ? researchData.liveSources.join(', ')
          : 'curated academic index + portal links';
      this.addThought(
        `Found ${researchData.papers.length} new paper(s) (${srcLabel}). Reviewing them one by one...`,
        'reasoning'
      );
    }

    // Read search results like a human scanning the page
    this.state.activity = 'reading';
    this.broadcastState();
    const skimDelay = calculateReadingDelayMs(25, this.state.getBehaviorModifiers());
    await sleep(skimDelay);

    const papersToReview = researchData.papers.slice(0, count);
    let reviewedCount = 0;

    for (let i = 0; i < papersToReview.length; i++) {
      if (this.abortFlag) break;
      const paper = papersToReview[i];

      // Visually open the first few results in the browser viewport so user sees natural reading
      if (i < 4) {
        this.addThought(`Reviewing paper ${i + 1}/${papersToReview.length}: "${paper.title}".`, 'action');
        await this.humanMoveAndClick(`result:${paper.id}`);
        this.state.activity = 'reading';
        this.broadcastState();
        const readMs = Math.min(1400, calculateReadingDelayMs(this.browser.getVisibleWordCount(), this.state.getBehaviorModifiers()));
        await sleep(readMs);
      } else {
        this.addThought(`Reviewing paper ${i + 1}/${papersToReview.length}: "${paper.title}".`, 'action');
        await sleep(320);
      }

      if (saveStructuredNotes) {
        this.browser.saveArticleAsResearchNote(paper);
        reviewedCount += 1;
        this.broadcastState();
      }
      this.state.applyEvent('discovery', 0.5);

      if (i < 3 && i + 1 < papersToReview.length) {
        await this.humanMoveAndClick('backToSearch');
      }
    }

    if (saveStructuredNotes && reviewedCount > 0) {
      this.addChatMessage(
        'human',
        `Finished reviewing ${reviewedCount} new paper${reviewedCount > 1 ? 's' : ''} on "${query}"${
          researchData.skippedCount > 0 ? ` (skipped ${researchData.skippedCount} already-reviewed paper${researchData.skippedCount > 1 ? 's' : ''})` : ''
        }. Saved structured notes with paper links in the Notes section!`
      );
      this.broadcastState();
    }
  }

  async actSaveArticleToNotes() {
    if (!this.browser.getActiveTab().url.startsWith('browser://article/')) return;
    const currentTitle = this.browser.activeArticle?.title;
    const alreadySaved = currentTitle && this.browser.notes.some((n) => n.title === currentTitle);
    if (!alreadySaved) {
      this.addThought('Saving structured paper insights into my Notes tab.', 'action');
      await this.humanMoveAndClick('saveToNotesBtn');
      await sleep(260);
    }
    await this.humanMoveAndClick('tab:tab-2');
    await sleep(400);
  }

  async runResearchTopic(topic) {
    const clean = String(topic || '').trim();
    if (!clean) return null;
    this.state.applyEvent('user_message', 1);
    this.pendingResearch = { topic: clean };
    this.researchDialog = { step: 'awaiting_count', topic: clean };
    this.addChatMessage('user', `Research topic: ${clean}`);
    this.addThought(`User added research topic "${clean}". Waiting for paper count (1-10).`, 'reasoning');
    const promptMsg = this.addChatMessage(
      'human',
      'How many papers you want me to review? (Minimum 1, maximum 10)'
    );
    this.broadcastState();
    return { awaitingCount: true, topic: clean, reply: promptMsg };
  }

  async actWriteNote(title, body) {
    this.addThought(`Switching to Notes to write "${title}".`, 'action');
    await this.humanMoveAndClick('tab:tab-2');
    await this.humanType('noteTitle', title);
    await sleep(220);
    await this.humanType('noteBody', body);
    await sleep(240);
    await this.humanMoveAndClick('saveNoteBtn');
  }

  async actAddTask(taskText) {
    this.addThought(`Opening Task Board to add "${taskText}".`, 'action');
    await this.humanMoveAndClick('tab:tab-3');
    await this.humanType('taskInput', taskText);
    await sleep(200);
    await this.humanMoveAndClick('addTaskBtn');
  }

  async actWriteJournal(text) {
    this.addThought('Writing a quick personal reflection in my Journal.', 'action');
    await this.humanMoveAndClick('tab:tab-4');
    await this.humanType('journalInput', text);
    await sleep(220);
    await this.humanMoveAndClick('saveJournalBtn');
  }

  async actTakeRest() {
    this.state.activity = 'resting';
    this.state.applyEvent('rest_break', 1);
    this.addThought('Stepping back from the screen for a quick mental reset.', 'biological');
    this.broadcastState();
    await sleep(2600);
    this.state.activity = 'awake_idle';
    this.broadcastState();
  }

  handleProactiveTrigger(trigger) {
    if (!this.state.proactiveEnabled) return;
    if (trigger.type === 'take_break') {
      this.addThought(trigger.reason, 'proactive');
      this.enqueueActions([{ type: 'take_rest' }], 'Self-care rest break');
    } else if (trigger.type === 'curious_browse') {
      const topic = CURIOUS_TOPICS[Math.floor(Math.random() * CURIOUS_TOPICS.length)];
      this.addThought(`Got a bit bored — feeling curious about "${topic}".`, 'proactive');
      this.enqueueActions([{ type: 'search_and_read', query: topic }], `Curious browsing: ${topic}`);
    } else if (trigger.type === 'check_in') {
      if (this.chatHistory.length === 0) return;
      const mood = this.state.getMood();
      this.addThought('Decided to say hello since things have been quiet.', 'proactive');
      this.addChatMessage(
        'human',
        `Hey — just checking in! Things are quiet here and I'm feeling ${mood}. Want me to look up anything or help organize your tasks?`
      );
      this.broadcastState();
    }
  }

  stopCurrentTask() {
    this.abortFlag = true;
    this.state.activity = 'awake_idle';
    this.state.currentTask = null;
    this.addThought('Paused what I was doing.', 'control');
    this.broadcastState();
  }
}
