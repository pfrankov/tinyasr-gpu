import { staticEncoder, relatedRows } from './semantic-index.js';

let model;
const vectors = [];

self.onmessage = ({data}) => {
  if (data.weights) {
    model = staticEncoder(data.weights, data.tokenizer);
    return;
  }
  const { term, from, paragraphs, excluded } = data;
  vectors.length = from;
  for (const text of paragraphs) vectors.push(model.encode(text));
  self.postMessage({ rows: relatedRows(vectors, model.encode(term), new Set(excluded), model.alignment) });
};
