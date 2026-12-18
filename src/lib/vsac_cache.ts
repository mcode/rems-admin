import axios from 'axios';
import type { Library, ValueSet } from 'fhir/r4';
import { FhirUtilities } from '../fhir/utilities';
import ValueSetModel from './schemas/resources/ValueSet';

const VSAC_VALUE_SET_BASE_URL = new URL('https://cts.nlm.nih.gov/fhir/ValueSet/');
const FHIR_ID_PATTERN = /^[A-Za-z0-9.-]{1,64}$/;

interface ValueSetDownloadResult {
  valueSet?: ValueSet;
  cached?: boolean;
  error?: string;
}

class VsacCache {
  cacheDir: string;
  apiKey: string;
  onlyVsac: boolean;
  base_version: string;

  constructor(cacheDir: string, apiKey: string, onlyVsac = false, base_version = '4_0_0') {
    this.cacheDir = cacheDir;
    this.apiKey = apiKey;
    this.onlyVsac = onlyVsac;
    this.base_version = base_version;
  }

  /**
   *
   * @param library The library to cache ValueSets for
   * @param forceReload flag to force reaching ValueSets already cached
   * @returns Map of caching results url: {ValueSet, error, cached}
   */
  async cacheLibrary(library: Library, forceReload = false) {
    const valueSets = this.collectLibraryValueSets(library);
    return await this.cacheValueSets(valueSets, forceReload);
  }

  /**
   *
   * @param obj Questionnaire|item object to cache ValueSets for
   * @param forceReload flag to force reaching ValueSets already cached
   * @returns Map of caching results url: {valueSet, error, cached}
   */

  async cacheQuestionnaireItems(obj: any, forceReload = false) {
    const valueSets = this.collectQuestionnaireValueSets(obj);
    return await this.cacheValueSets(valueSets, forceReload);
  }

  /**
   *
   * @param library The fhir Library to download ValueSets from
   * @returns a Set that includes all of the ValueSet urls found in the Library
   */
  collectLibraryValueSets(library: Library) {
    const valueSets = new Set<string>();
    if (library.resourceType !== 'Library') return valueSets;

    for (const requirement of library.dataRequirement ?? []) {
      for (const filter of requirement?.codeFilter ?? []) {
        const valueSet = filter?.valueSet;
        if (typeof valueSet === 'string') valueSets.add(valueSet);
      }
    }
    return valueSets;
  }

  /**
   *
   * @param obj the Questionnaire object or item to collect answerValueSet urls from
   * @returns a Set that includes all of the ValueSets in the passed object.  This returns values for sub items as well
   */
  collectQuestionnaireValueSets(obj: any) {
    const items = obj.item;
    let valueSets = new Set<string>();
    items.forEach(async (item: any) => {
      if (item.answerValueSet) {
        valueSets.add(item.answerValueSet);
      }
      if (item.item) {
        valueSets = new Set<string>([...valueSets, ...this.collectQuestionnaireValueSets(item)]);
      }
    });
    // ensure only unique values
    return valueSets;
  }

  /**
   *
   * @param valueSets The ValueSets to cache
   * @param forceReload flag to force downloading and caching of the ValueSets
   * @returns a Map with the return values from caching the ValueSets.
   */
  async cacheValueSets(valueSets: Set<string> | [], forceReload = false) {
    const values = Array.from(valueSets);
    const results: ValueSet[] = [];
    await Promise.all(
      values.map(async vs => {
        const vsResource = await this.downloadAndCacheValueSet(vs, forceReload);
        if (vsResource) {
          results.push(vsResource);
        }
      })
    );
    return results;
  }

  /**
   *
   * @param idOrUrl the Url to download
   * @param forceReload  flag to force recaching already cached values
   * @returns Map that contains results url: {cached, ValueSet, error}
   */
  async downloadAndCacheValueSet(idOrUrl: string, forceReload = false) {
    const isVsCached = await this.isCached(idOrUrl);
    if (forceReload || !isVsCached) {
      const vs = await this.downloadValueSet(idOrUrl);
      if (vs.error) {
        console.warn(vs.error);
      } else if (vs.valueSet) {
        await this.storeValueSet(this.getValueSetId(idOrUrl), vs.valueSet);
        vs.cached = true;
      }
      return vs.valueSet;
    } else if (isVsCached) {
      return isVsCached; // returns cached resource if available
    }
  }

  async downloadValueSet(idOrUrl: string): Promise<ValueSetDownloadResult> {
    try {
      const { data } = await axios.request<ValueSet>({
        headers: { Accept: 'application/json+fhir' },
        ...this.buildValueSetRequest(idOrUrl)
      });
      return { valueSet: data };
    } catch (error) {
      // Axios errors can contain the API key and the original request URL.
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const statusSuffix = status ? ` (HTTP ${status})` : '';
      return { error: `ValueSet request failed${statusSuffix}` };
    }
  }

  /**
   *
   * @param idOrUrl url to test if already cached
   * @returns true or false
   */
  async isCached(idOrUrl: string): Promise<ValueSet | null | undefined> {
    const id = this.getValueSetId(idOrUrl);
    // Query our collection for this observation
    return await ValueSetModel.findOne({ id: id.toString() });
  }

  /**
   * Stores a ValueSet in the cache.  This currently only works for new inserts and will not update
   * any resources currently cached.  This will be updated with a move to Mongo.
   * @param vs the ValueSet to cache
   */
  async storeValueSet(id: string, vs: ValueSet) {
    if (!vs.id) {
      vs.id = id;
    }
    return await FhirUtilities.store(vs, ValueSetModel);
  }

  /**
   *
   * @param idOrUrl the url to cache
   * @returns identifier used to cache the vs
   */
  getValueSetId(idOrUrl: string) {
    // is this a url or an id
    if (idOrUrl.startsWith('http://') || idOrUrl.startsWith('https://')) {
      const url = new URL(idOrUrl);
      const parts = url.pathname.split('/');
      return parts[parts.length - 1];
    }
    return idOrUrl;
  }

  /**
   * Clear all of the cached ValueSets
   * This currently does not work since merging and updating to use TingoDB.  Drop collection in TingoDB is broken
   *
   */
  clearCache() {
    // drop the collection
    try {
      ValueSetModel.collection.drop();
    } catch (e) {
      console.error(e);
    }
  }

  private buildValueSetRequest(idOrUrl: string) {
    const url = FHIR_ID_PATTERN.test(idOrUrl)
      ? new URL(idOrUrl, VSAC_VALUE_SET_BASE_URL)
      : new URL(idOrUrl);
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) {
      throw new Error('Invalid ValueSet URL');
    }

    if (url.hostname !== VSAC_VALUE_SET_BASE_URL.hostname) {
      if (this.onlyVsac) throw new Error('Cannot download non-VSAC ValueSets');
      return { url: url.href };
    }

    return {
      url: buildVsacExpansionUrl(url),
      auth: { username: 'apikey', password: this.apiKey },
      maxRedirects: 0
    };
  }
}

function buildVsacExpansionUrl(url: URL) {
  const basePath = VSAC_VALUE_SET_BASE_URL.pathname;
  const id = url.pathname.slice(basePath.length).replace(/\/$/, '');
  if (url.port || !url.pathname.startsWith(basePath) || !FHIR_ID_PATTERN.test(id)) {
    throw new Error('Invalid VSAC ValueSet URL');
  }

  // FHIR identifiers may use HTTP. Send credentials only to the fixed HTTPS endpoint.
  return new URL(`${id}/$expand${url.search}`, VSAC_VALUE_SET_BASE_URL).href;
}

export default VsacCache;
