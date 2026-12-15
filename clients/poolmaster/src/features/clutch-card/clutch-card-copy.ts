import { displayString } from '@poolmaster/contract/display-strings';
/**
 * The Clutch Card page's words (#2507), as approved for its concept (hype copy, not mechanics).
 * Display strings only: every number, list, date and formula on the page comes from the API.
 * Never "fantasy", "DFS", "bet", "odds", "props", "win cash" or "prizes" (`ux-rules.md` §13
 * item 4); players are "stars".
 */
export const CLUTCH_CARD_COPY = {
  get eyebrow() {
    return displayString('page.clutchCard.copyEyebrow');
  },
  get tagline() {
    return displayString('page.clutchCard.copyTagline');
  },
  get taglineQuestion() {
    return displayString('page.clutchCard.copyTaglineQuestion');
  },
  get lede() {
    return displayString('page.clutchCard.copyLede');
  },
  get start() {
    return displayString('page.clutchCard.copyStart');
  },
  get seeCards() {
    return displayString('page.clutchCard.copySeeCards');
  },
  get heroNote() {
    return displayString('page.clutchCard.copyHeroNote');
  },
  cardTypes: {
    get eyebrow() {
      return displayString('page.clutchCard.copyCardTypesEyebrow');
    },
    get title() {
      return displayString('page.clutchCard.copyCardTypesTitle');
    },
    get intro() {
      return displayString('page.clutchCard.copyCardTypesIntro');
    },
  },
  calendar: {
    get eyebrow() {
      return displayString('page.clutchCard.copyCalendarEyebrow');
    },
    get title() {
      return displayString('page.clutchCard.copyCalendarTitle');
    },
    get intro() {
      return displayString('page.clutchCard.copyCalendarIntro');
    },
    get open() {
      return displayString('page.clutchCard.copyCalendarOpen');
    },
    get notYet() {
      return displayString('page.clutchCard.copyCalendarNotYet');
    },
    get picksClose() {
      return displayString('page.clutchCard.copyCalendarPicksClose');
    },
  },
  why: {
    get eyebrow() {
      return displayString('page.clutchCard.copyWhyEyebrow');
    },
    get title() {
      return displayString('page.clutchCard.copyWhyTitle');
    },
    get reasons() {
      return [
        { title: displayString('page.clutchCard.copyWhyReason1Title'), body: displayString('page.clutchCard.copyWhyReason1Body') },
        { title: displayString('page.clutchCard.copyWhyReason2Title'), body: displayString('page.clutchCard.copyWhyReason2Body') },
        { title: displayString('page.clutchCard.copyWhyReason3Title'), body: displayString('page.clutchCard.copyWhyReason3Body') },
        { title: displayString('page.clutchCard.copyWhyReason4Title'), body: displayString('page.clutchCard.copyWhyReason4Body') },
      ];
    },
  },
  howItPlays: {
    get eyebrow() {
      return displayString('page.clutchCard.copyHowItPlaysEyebrow');
    },
    get title() {
      return displayString('page.clutchCard.copyHowItPlaysTitle');
    },
    get intro() {
      return displayString('page.clutchCard.copyHowItPlaysIntro');
    },
  },
  faq: {
    get eyebrow() {
      return displayString('page.clutchCard.copyFaqEyebrow');
    },
    get title() {
      return displayString('page.clutchCard.copyFaqTitle');
    },
    get items() {
      return [
        { question: displayString('page.clutchCard.copyFaq1Question'), answer: displayString('page.clutchCard.copyFaq1Answer') },
        { question: displayString('page.clutchCard.copyFaq2Question'), answer: displayString('page.clutchCard.copyFaq2Answer') },
        { question: displayString('page.clutchCard.copyFaq3Question'), answer: displayString('page.clutchCard.copyFaq3Answer') },
        { question: displayString('page.clutchCard.copyFaq4Question'), answer: displayString('page.clutchCard.copyFaq4Answer') },
      ];
    },
  },
  closing: {
    get title() {
      return displayString('page.clutchCard.copyClosingTitle');
    },
    get question() {
      return displayString('page.clutchCard.copyClosingQuestion');
    },
  },
  get noCards() {
    return displayString('page.clutchCard.copyNoCards');
  },
  get seeHowToPlay() {
    return displayString('page.clutchCard.copySeeHowToPlay');
  },
  get disclaimer() {
    return displayString('page.clutchCard.copyDisclaimer');
  },
} as const;
