// Face "embeddings" are lists of numbers (e.g. 192 numbers from MobileFaceNet)
// that the phone produces from a face photo. Two photos of the same person give
// lists that point in nearly the same direction. We measure that with
// "cosine similarity": 1.0 = identical, around 0 = unrelated.

// Scale a list so its length is 1. Makes comparisons fair.
function normalize(vec) {
  const len = Math.sqrt(vec.reduce((sum, x) => sum + x * x, 0)) || 1;
  return vec.map((x) => x / len);
}

// Average of several embeddings (from the 3 registration selfies), then normalized.
function averageEmbedding(list) {
  const size = list[0].length;
  const sum = new Array(size).fill(0);
  for (const vec of list.map(normalize)) vec.forEach((x, i) => { sum[i] += x; });
  return normalize(sum);
}

function cosineSimilarity(a, b) {
  const na = normalize(a);
  const nb = normalize(b);
  return na.reduce((sum, x, i) => sum + x * nb[i], 0);
}

module.exports = { normalize, averageEmbedding, cosineSimilarity };
