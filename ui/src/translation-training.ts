export const translationTrainerType = 'forge.translation-trainer';
export type TranslationDirection = 'ruEn' | 'enRu';
export type TranslationCategory = 'expressions' | 'sentences';
export type TranslationOptions = { direction: TranslationDirection; category: TranslationCategory };
export type TranslationResult = TranslationOptions & { total: number; matched: number; selfAccepted: number; skipped: number };
export type TranslationDocument = TranslationOptions & { lastResult?: TranslationResult };
export type TranslationExercise = { source: string; sourceLanguage: 'ru' | 'en'; targetLanguage: 'ru' | 'en'; answers: readonly string[] };

export const translationDirections: Record<TranslationDirection, string> = { ruEn: 'Russian → English', enRu: 'English → Russian' };
export const translationCategories: Record<TranslationCategory, string> = { expressions: 'Expressions', sentences: 'Sentences' };

type Pair = { ru: readonly string[]; en: readonly string[] };
const corpus: Record<TranslationCategory, readonly Pair[]> = {
  expressions: [
    { ru: ['заранее спасибо', 'спасибо заранее'], en: ['thanks in advance', 'thank you in advance'] },
    { ru: ['на всякий случай', 'на всякий случай, если понадобится'], en: ['just in case', 'in case it is needed'] },
    { ru: ['без лишней спешки', 'не торопясь'], en: ['without rushing', 'without any rush', 'at a leisurely pace'] },
    { ru: ['по дороге домой', 'на пути домой'], en: ['on the way home', 'on my way home'] },
    { ru: ['как можно скорее', 'при первой возможности'], en: ['as soon as possible', 'at the earliest opportunity'] },
    { ru: ['с первого взгляда', 'при первом взгляде'], en: ['at first glance', 'at first sight'] },
    { ru: ['в конце концов', 'в конечном счёте'], en: ['in the end', 'when all is said and done'] },
    { ru: ['время от времени', 'время от времени, нечасто'], en: ['from time to time', 'every now and then', 'once in a while'] },
    { ru: ['по собственному желанию', 'по своей воле'], en: ['of your own accord', 'of your own free will'] },
    { ru: ['при хорошей погоде', 'если погода будет хорошей'], en: ['weather permitting', 'if the weather is good'] },
    { ru: ['держать слово', 'выполнять обещание', 'сдержать слово'], en: ['keep your word', 'keep a promise', 'keep your promise'] },
    { ru: ['не упустить возможность', 'не упустить шанс'], en: ['not to miss the opportunity', 'not to miss the chance'] },
    { ru: ['отложить встречу', 'перенести встречу на потом'], en: ['postpone the meeting', 'put off the meeting'] },
    { ru: ['оставаться на связи', 'поддерживать связь'], en: ['stay in touch', 'keep in touch'] },
    { ru: ['войти в привычку', 'стать привычкой'], en: ['become a habit', 'turn into a habit'] },
    { ru: ['принять решение', 'определиться с выбором'], en: ['make a decision', 'make up your mind'] },
    { ru: ['навести порядок на столе', 'убрать на столе'], en: ['tidy up the desk', 'tidy the desk', 'clean up the desk'] },
    { ru: ['измениться к лучшему', 'стать лучше'], en: ['change for the better', 'take a turn for the better'] },
    { ru: ['прийти к соглашению', 'достичь соглашения'], en: ['reach an agreement', 'come to an agreement'] },
    { ru: ['за счёт компании', 'на средства компании'], en: ['at the company’s expense', 'paid for by the company'] },
  ],
  sentences: [
    { ru: ['Закрой, пожалуйста, окно, потому что на улице шумно.', 'Пожалуйста, закрой окно, на улице шумно.'], en: ['Please close the window because it’s noisy outside.', 'Please shut the window since it’s noisy outside.'] },
    { ru: ['Я оставила ключи на кухонном столе.', 'Я оставил ключи на кухонном столе.'], en: ['I left the keys on the kitchen table.', 'I left my keys on the kitchen table.'] },
    { ru: ['Мы встретимся у входа в музей.', 'Встретимся у входа в музей.'], en: ['We’ll meet at the entrance to the museum.', 'Let’s meet at the museum entrance.'] },
    { ru: ['Если поезд опоздает, я тебе позвоню.', 'Я позвоню тебе, если поезд опоздает.'], en: ['If the train is late, I’ll call you.', 'I’ll call you if the train is late.'] },
    { ru: ['Ей понадобилось несколько минут, чтобы найти билет.', 'Ей потребовалось несколько минут, чтобы найти билет.'], en: ['It took her a few minutes to find the ticket.', 'She needed a few minutes to find her ticket.'] },
    { ru: ['У нас ещё есть время, чтобы выпить кофе.', 'Мы ещё успеем выпить кофе.'], en: ['We still have time for a coffee.', 'We still have time to have coffee.'] },
    { ru: ['Пока я готовил ужин, она накрывала на стол.', 'Она накрывала на стол, пока я готовил ужин.'], en: ['While I was making dinner, she was setting the table.', 'She was setting the table while I was cooking dinner.'] },
    { ru: ['Я не заметил, что магазин уже закрылся.', 'Я не заметила, что магазин уже закрыт.'], en: ['I didn’t notice that the shop had already closed.', 'I didn’t notice the store was already closed.'] },
    { ru: ['Можешь показать мне, как работает эта программа?', 'Не мог бы ты показать, как работает эта программа?'], en: ['Can you show me how this program works?', 'Could you show me how this program works?'] },
    { ru: ['Вчера здесь собралось больше людей, чем мы ожидали.', 'Вчера сюда пришло больше людей, чем мы ожидали.'], en: ['More people came here yesterday than we expected.', 'More people gathered here yesterday than we had expected.'] },
    { ru: ['Мы решили перенести встречу на пятницу.', 'Мы решили отложить встречу до пятницы.'], en: ['We decided to move the meeting to Friday.', 'We decided to postpone the meeting until Friday.'] },
    { ru: ['Не забудь взять зонт, когда будешь выходить.', 'Не забудьте взять зонт, когда будете выходить.'], en: ['Don’t forget to take an umbrella when you leave.', 'Remember to take an umbrella when you go out.'] },
    { ru: ['Этот маршрут короче, но по нему ходит меньше автобусов.', 'Этот маршрут короче, но автобусы по нему ходят реже.'], en: ['This route is shorter, but fewer buses run on it.', 'This route is shorter, but the buses run less often.'] },
    { ru: ['Я бы заказала суп, если бы он был в меню.', 'Я бы заказал суп, если бы он был в меню.'], en: ['I’d order soup if it were on the menu.', 'I would order the soup if it was on the menu.'] },
    { ru: ['Я ещё ни разу не был в этом городе.', 'Я никогда раньше не была в этом городе.'], en: ['I’ve never been to this city before.', 'I have never been to this city.'] },
    { ru: ['Объясни, пожалуйста, почему это так важно.', 'Пожалуйста, объясните, почему это так важно.'], en: ['Please explain why this is so important.', 'Could you explain why this is so important?'] },
    { ru: ['Мы починили велосипед до того, как пошёл дождь.', 'Мы отремонтировали велосипед до начала дождя.'], en: ['We fixed the bike before it started raining.', 'We repaired the bicycle before the rain started.'] },
    { ru: ['Он работает дома с тех пор, как переехал.', 'С тех пор как он переехал, он работает из дома.'], en: ['He’s been working from home since he moved.', 'He has worked from home since moving.'] },
    { ru: ['На нижней полке есть чистые полотенца.', 'Чистые полотенца лежат на нижней полке.'], en: ['There are clean towels on the bottom shelf.', 'The clean towels are on the bottom shelf.'] },
    { ru: ['Мне пришлось вернуться, потому что я забыла документы.', 'Мне пришлось вернуться, так как я забыл документы.'], en: ['I had to go back because I’d forgotten my documents.', 'I had to return because I forgot my documents.'] },
  ],
};

export function translationExercises({ direction, category }: TranslationOptions): TranslationExercise[] {
  const sourceLanguage = direction === 'ruEn' ? 'ru' : 'en';
  const targetLanguage = direction === 'ruEn' ? 'en' : 'ru';
  return corpus[category].map(pair => ({ source: pair[sourceLanguage][0], sourceLanguage, targetLanguage, answers: pair[targetLanguage] }));
}

function normalizeAnswer(text: string) {
  return text.normalize('NFC').toLowerCase().replace(/ё/g, 'е').replace(/[’‘]/g, "'").replace(/["«»“”]/g, '')
    .replace(/[.!?,:;…()–—]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function matchesTranslation(answer: string, alternatives: readonly string[]) {
  const normalized = normalizeAnswer(answer);
  return Boolean(normalized) && alternatives.some(alternative => normalizeAnswer(alternative) === normalized);
}

const directions = ['ruEn', 'enRu'] as const;
const categories = ['expressions', 'sentences'] as const;
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export function translationDocument(payload: string): TranslationDocument {
  const decoded = JSON.parse(payload) as Partial<TranslationDocument> | null;
  const settings: TranslationDocument = {
    direction: decoded?.direction === 'enRu' ? 'enRu' : 'ruEn',
    category: decoded?.category === 'sentences' ? 'sentences' : 'expressions',
  };
  const result = decoded?.lastResult;
  if (result && directions.includes(result.direction) && categories.includes(result.category) && count(result.total) &&
    result.total > 0 && count(result.matched) && count(result.selfAccepted) && count(result.skipped) &&
    result.matched + result.selfAccepted + result.skipped <= result.total) settings.lastResult = result;
  return settings;
}
