export const ENGINE_PATH = 'assets/engine-contracts.json';

// Source declarations always use plain names. Dev builds bind the matching
// Dev product line into both the runtime and the verified inventory.
export function engineDeclaration(products, clientKey, channel, fromAsset = false) {
  if (channel && channel !== 'dev') throw new Error('Engine contracts support Live and Dev only');
  if (!Array.isArray(products) || !products.length || products.length > 50) throw new Error('engineContracts needs 1 to 50 products');
  const versions = list => {
    if (!Array.isArray(list) || !list.length || list.length > 20 || list.some(v => typeof v !== 'string' || !/^\d{1,6}\.\d{1,6}$/.test(v)) || new Set(list).size !== list.length) {
      throw new Error('Each engine contract needs distinct request and response versions such as 1.0');
    }
    return [...list].sort();
  };
  const seen = new Set();
  const prefix = clientKey + '--';
  const target = channel ? prefix + 'dev--' : prefix;
  const source = fromAsset ? target : prefix;
  const entries = products.map(item => {
    if (!item || Object.keys(item).sort().join() !== 'definitionKey,requestVersions,responseVersions' ||
        typeof item.definitionKey !== 'string' || !item.definitionKey.startsWith(source) ||
        target.length + item.definitionKey.length - source.length > 200 ||
        !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.definitionKey.slice(source.length)) || seen.has(item.definitionKey)) {
      throw new Error('Expected a unique engine definition key for the same client and lane');
    }
    seen.add(item.definitionKey);
    return { definitionKey: target + item.definitionKey.slice(source.length),
      requestVersions: versions(item.requestVersions), responseVersions: versions(item.responseVersions) };
  });
  return { version: 1, products: entries.sort((a, b) => a.definitionKey < b.definitionKey ? -1 : 1) };
}
