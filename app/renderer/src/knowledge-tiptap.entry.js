import { createRenderer, imageLayout, safeURL } from './knowledge-renderer.js';
import { TiptapKnowledgeEditor } from './knowledge-tiptap-editor.js';
import './knowledge-tiptap-editor.css';

const instances = new WeakMap();

window.LoopKnowledgeEditor = {
  create: async options => new TiptapKnowledgeEditor({ ...options, imageLayout }, { createRenderer, safeURL, instances }),
  createRenderer,
  safeURL,
  instances,
};
