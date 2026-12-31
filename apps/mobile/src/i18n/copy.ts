import { useI18n } from './index';

export type Copy = (en: string, es: string, fil: string) => string;
export const localized =
  (locale: string): Copy =>
  (en, es, fil) =>
    locale === 'es' ? es : locale === 'fil' ? fil : en;
export const useCopy = () => localized(useI18n().locale);
