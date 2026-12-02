import { randomUUID } from 'crypto';
import { Resource } from 'fhir/r4';

interface Source {
  label: string;
  url: URL;
  icon?: URL;
}
export interface Action {
  type: string;
  description: string;
  resource?: Resource | string;
}
export interface Suggestion {
  label: string;
  uuid: string;
  actions: Action[];
}
export interface Link {
  label: string;
  url: URL;
  type: linkType;
  appContext?: string;
}
type linkType = 'absolute' | 'smart';
type indicatorType = 'info' | 'warning' | 'critical';
export default class Card {
  uuid: string;
  summary: string;
  detail?: string;
  indicator: indicatorType;
  source: Source;
  suggestions?: Suggestion[];
  selectionBehavior?: 'at-most-one' | 'any';
  links?: Link[];

  constructor(
    summary: string,
    detail: string | undefined,
    source: Source,
    indicator: indicatorType = 'info'
  ) {
    this.uuid = randomUUID();
    this.summary = summary;
    this.detail = detail;
    this.source = source;
    this.indicator = indicator;
  }

  get card() {
    return this;
  }
  addSuggestions(suggestions: Suggestion[]) {
    if (suggestions.length) {
      this.suggestions = (this.suggestions ?? []).concat(suggestions);
      this.selectionBehavior ??= 'any';
    }
  }
  addSuggestion(suggestion: Suggestion) {
    this.addSuggestions([suggestion]);
  }
  addLinks(links: Link[]) {
    if (this.links) {
      this.links = this.links.concat(links);
    } else {
      this.links = links;
    }
  }
  addLink(link: Link) {
    if (this.links) {
      this.links?.push(link);
    } else {
      this.links = [link];
    }
  }
  generateCard() {
    return this;
  }
}
