import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import { HumanAgent } from './engine/humanAgent.js';
import { createZipBuffer, fetchImageBuffer, sanitizeFilename } from './engine/imageDownload.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const dataDir = path.join(rootDir, 'data');

export function createServerApp() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  const agent = new HumanAgent({ dataDir });
  agent.startLoop();

  // REST API endpoints
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, name: agent.state.personality.name });
  });

  app.get('/api/state', (_req, res) => {
    res.json(agent.getFullSnapshot());
  });

  app.post('/api/chat', async (req, res) => {
    try {
      const { message } = req.body || {};
      if (!message || !String(message).trim()) {
        return res.status(400).json({ error: 'message is required' });
      }
      const result = await agent.receiveUserMessage(message);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/personality', (req, res) => {
    agent.state.updatePersonality(req.body || {});
    agent.addThought('Adjusted my personality calibration.', 'system');
    agent.broadcastState();
    res.json(agent.state.getSnapshot());
  });

  app.post('/api/voice', (req, res) => {
    const { voiceGender } = req.body || {};
    if (voiceGender !== 'male' && voiceGender !== 'female') {
      return res.status(400).json({ error: "voiceGender must be 'male' or 'female'" });
    }
    agent.state.updatePersonality({ voiceGender });
    agent.addThought(`Switched voice profile to ${voiceGender}.`, 'system');
    agent.broadcastState();
    res.json(agent.state.getSnapshot());
  });

  app.post('/api/brain', (req, res) => {
    agent.brain.configure(req.body || {});
    agent.addThought(`Switched cognitive adapter to ${agent.brain.provider} (${agent.brain.getEffectiveModel()}).`, 'system');
    agent.broadcastState();
    res.json(agent.brain.getPublicConfig());
  });

  app.post('/api/simulate', (req, res) => {
    const { action, hourOffset, proactiveEnabled } = req.body || {};
    if (typeof hourOffset === 'number') {
      agent.state.simulatedHourOffset = hourOffset;
    }
    if (typeof proactiveEnabled === 'boolean') {
      agent.state.proactiveEnabled = proactiveEnabled;
    }
    if (action === 'rest') {
      agent.enqueueActions([{ type: 'take_rest' }], 'Manual rest break');
    } else if (action === 'drain') {
      agent.state.energy = 0.24;
      agent.state.boredom = 0.55;
      agent.addThought('Energy dropped sharply — feeling quite tired.', 'biological');
    } else if (action === 'energize') {
      agent.state.energy = 0.94;
      agent.state.stress = 0.08;
      agent.state.pleasure = 0.55;
      agent.state.activity = 'awake_idle';
      agent.addThought('Feeling refreshed and wide awake!', 'biological');
    } else if (action === 'stop') {
      agent.stopCurrentTask();
    } else if (action === 'clear_memories') {
      agent.memory.clear(false);
      agent.syncActiveSession();
      agent.addThought('Cleared memory bank for this chat.', 'system');
    }
    agent.broadcastState();
    res.json(agent.getFullSnapshot());
  });

  // Allow user direct clicks on the virtual browser too
  app.post('/api/browser/click', (req, res) => {
    const { elementId } = req.body || {};
    if (elementId) {
      agent.browser.clickElement(elementId);
      agent.broadcastState();
    }
    res.json(agent.browser.getSnapshot());
  });

  // Notes endpoints so users can view, create, copy, or delete notes
  app.get('/api/notes', (_req, res) => {
    res.json({ notes: agent.browser.notes });
  });

  app.post('/api/notes', (req, res) => {
    const { title, body } = req.body || {};
    const note = agent.browser.addNote({ title, body, author: 'User' });
    if (!note) {
      return res.status(400).json({ error: 'title or body is required' });
    }
    agent.broadcastState();
    res.json({ note, notes: agent.browser.notes });
  });

  app.delete('/api/notes/:id', (req, res) => {
    const deleted = agent.browser.deleteNote(req.params.id);
    if (deleted) agent.broadcastState();
    res.json({ deleted, notes: agent.browser.notes });
  });

  // Multi-chat endpoints: list, create new chat, switch chat, delete chat (and its notes + memories)
  app.get('/api/chats', (_req, res) => {
    res.json({
      activeChatId: agent.chatStore.activeChatId,
      chats: agent.chatStore.getSummaryList(),
    });
  });

  app.post('/api/chats', (_req, res) => {
    const session = agent.createNewChat();
    res.json({
      session,
      activeChatId: agent.chatStore.activeChatId,
      chats: agent.chatStore.getSummaryList(),
    });
  });

  app.post('/api/chats/:id/select', (req, res) => {
    const session = agent.selectChat(req.params.id);
    if (!session) {
      return res.status(404).json({ error: 'Chat not found' });
    }
    res.json({
      session,
      activeChatId: agent.chatStore.activeChatId,
      chats: agent.chatStore.getSummaryList(),
    });
  });

  app.delete('/api/chats/:id', (req, res) => {
    const result = agent.deleteChat(req.params.id);
    res.json({
      deleted: result.deleted,
      activeChatId: agent.chatStore.activeChatId,
      chats: agent.chatStore.getSummaryList(),
    });
  });

  app.post('/api/images/dock', (_req, res) => {
    agent.dockFrontImagesToLeft();
    res.json({ frontImages: agent.frontImages, dockedImages: agent.dockedImages });
  });

  app.get('/api/image/download', async (req, res) => {
    try {
      const targetUrl = req.query.url;
      const requestedName = req.query.filename || 'image';
      if (!targetUrl) {
        return res.status(400).json({ error: 'url is required' });
      }
      const { buffer, contentType, ext } = await fetchImageBuffer(String(targetUrl));
      const base = sanitizeFilename(requestedName, 'image').replace(/\.(jpg|jpeg|png|webp|gif|svg|bmp|avif)$/i, '');
      const filename = `${base}${ext}`;
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch (err) {
      res.status(400).json({ error: err.message || 'Could not download image' });
    }
  });

  app.post('/api/images/download-zip', async (req, res) => {
    try {
      const { images, zipName } = req.body || {};
      if (!Array.isArray(images) || images.length === 0) {
        return res.status(400).json({ error: 'images array is required' });
      }

      const settled = await Promise.allSettled(
        images.slice(0, 30).map(async (item, idx) => {
          const srcUrl = typeof item === 'string' ? item : item?.url || item?.thumbUrl;
          if (!srcUrl) throw new Error('Missing URL');
          const { buffer, ext } = await fetchImageBuffer(srcUrl);
          const rawTitle = typeof item === 'object' ? item?.title : '';
          const base = sanitizeFilename(rawTitle, `image_${idx + 1}`).replace(
            /\.(jpg|jpeg|png|webp|gif|svg|bmp|avif)$/i,
            '',
          );
          const indexPrefix = String(idx + 1).padStart(2, '0');
          return {
            name: `${indexPrefix}_${base}${ext}`,
            buffer,
          };
        }),
      );

      const files = settled
        .filter((r) => r.status === 'fulfilled')
        .map((r) => r.value);

      if (files.length === 0) {
        return res.status(400).json({ error: 'Failed to download any of the requested images' });
      }

      const zipBuffer = createZipBuffer(files);
      const safeZip = `${sanitizeFilename(zipName || 'saide-images', 'saide-images').replace(/\.zip$/i, '')}.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safeZip}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err.message || 'Failed to package images' });
    }
  });

  app.post('/api/research', async (req, res) => {
    const { topic } = req.body || {};
    if (!topic || !String(topic).trim()) {
      return res.status(400).json({ error: 'topic is required' });
    }
    const result = await agent.runResearchTopic(topic);
    res.json(result);
  });

  // Serve built frontend in production
  const distDir = path.join(rootDir, 'dist');
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/ws')) return next();
    res.sendFile(path.join(distDir, 'index.html'), (err) => {
      if (err) res.status(404).send('Frontend not built yet. Run vite dev or npm run build.');
    });
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

  const broadcast = (type, payload) => {
    const msg = JSON.stringify({ type, payload });
    for (const client of wss.clients) {
      if (client.readyState === 1) {
        client.send(msg);
      }
    }
  };

  agent.on('snapshot', (data) => broadcast('snapshot', data));
  agent.on('browser', (data) => broadcast('browser', data));
  agent.on('thought', (data) => broadcast('thought', data));
  agent.on('chat', (data) => broadcast('chat', data));

  wss.on('connection', (ws) => {
    ws.send(JSON.stringify({ type: 'snapshot', payload: agent.getFullSnapshot() }));
  });

  return { app, server, agent, wss };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT || 3001);
  const { server } = createServerApp();
  server.listen(port, () => {
    console.log(`ViewLike Human server running at http://localhost:${port}`);
  });
}
