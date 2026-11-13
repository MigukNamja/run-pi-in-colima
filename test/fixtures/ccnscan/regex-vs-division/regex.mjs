const re = /a\/b|c{2}/g;

function twoMatches(x) {
  const hits = /[{}]+/.test(x) ? 1 : 0;
  return x.length / 2 + hits;
}
