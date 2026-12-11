import { getSettingIntSync } from './settingsService.js';

/**
 * Speaking Hour — har kuni bitta soat (default 20:00–21:00 Toshkent, admin panelda `prime_time_hour`),
 * hamma bir vaqtda keladi va sherik topiladi.
 *
 * Nega: jonli juftlashda eng katta muammo — kirgan odam navbatda hech kimni topmaydi va ketadi.
 * Foydalanuvchilar kam bo'lsa, ularni kun bo'yi emas, bitta soatga yig'ish kerak
 * (strategiya hisoboti, 2026-12-11). Kunning mavzusi suhbatni boshlashni osonlashtiradi:
 * "nima haqida gaplashamiz?" degan bo'shliq yo'qoladi.
 *
 * Mavzu sanaga qarab tanlanadi (Toshkent kuni), shuning uchun bot xabari, Home kartasi va
 * hamma foydalanuvchida bir xil bo'ladi; serverda holat saqlanmaydi.
 */

export interface SpeakingTopic {
  title: string;
  questions: string[];
}

// IELTS/Multilevel Part 1 uslubidagi kundalik mavzular. Savollar A2–B1 darajasida tushunarli bo'lsin.
export const SPEAKING_TOPICS: SpeakingTopic[] = [
  { title: 'Your hometown', questions: ['Where are you from?', 'What do you like most about your hometown?', 'How has it changed in recent years?'] },
  { title: 'Food', questions: ['What is your favourite dish?', 'Do you like cooking? Why or why not?', 'What food would you recommend to a tourist in Uzbekistan?'] },
  { title: 'Free time', questions: ['What do you usually do in your free time?', 'Do you prefer to relax alone or with friends?', 'Is there a new hobby you want to try?'] },
  { title: 'Studying English', questions: ['Why are you learning English?', 'What is the hardest part of English for you?', 'How do you practise speaking?'] },
  { title: 'Friends', questions: ['Tell me about your best friend.', 'How do you usually spend time with friends?', 'Is it easy to make new friends as an adult?'] },
  { title: 'Weather and seasons', questions: ['What is your favourite season? Why?', 'What do you do when the weather is bad?', 'Has the weather in your city changed?'] },
  { title: 'Technology', questions: ['Which app do you use the most?', 'Could you live without your phone for a week?', 'How does technology help you study?'] },
  { title: 'Travel', questions: ['Where did you travel last time?', 'Which country do you want to visit? Why?', 'Do you prefer travelling alone or in a group?'] },
  { title: 'Family', questions: ['How big is your family?', 'Who are you closest to in your family?', 'What do you usually do together on holidays?'] },
  { title: 'Work and future plans', questions: ['What do you do now — study or work?', 'What is your dream job?', 'Where do you see yourself in five years?'] },
  { title: 'Music', questions: ['What kind of music do you like?', 'Do you listen to music while you study?', 'Can you play any musical instrument?'] },
  { title: 'Sport and health', questions: ['Do you do any sport?', 'What do you do to stay healthy?', 'Is sport popular in your city?'] },
  { title: 'Films and series', questions: ['What was the last film you watched?', 'Do you watch films in English?', 'Would you like to be an actor? Why or why not?'] },
  { title: 'Shopping', questions: ['Do you like shopping?', 'Do you prefer online shopping or going to a shop?', 'What was the last thing you bought for yourself?'] },
  { title: 'Holidays and celebrations', questions: ['What is your favourite holiday?', 'How do people in Uzbekistan celebrate Navruz?', 'What do you usually eat on holidays?'] },
  { title: 'Books and reading', questions: ['Do you like reading?', 'What was the last book you read?', 'Do you prefer paper books or e-books?'] },
  { title: 'Your daily routine', questions: ['What time do you usually wake up?', 'What is the busiest part of your day?', 'Would you like to change your routine?'] },
  { title: 'Social media', questions: ['Which social media do you use every day?', 'How much time do you spend on it?', 'Is social media good or bad for young people?'] },
  { title: 'Transport', questions: ['How do you usually get to school or work?', 'Do you like using public transport?', 'Would you like to have a car? Why?'] },
  { title: 'Animals and pets', questions: ['Do you have a pet?', 'What animal would you like to have?', 'Are pets popular in Uzbekistan?'] },
  { title: 'Clothes and fashion', questions: ['What clothes do you usually wear?', 'Do you follow fashion?', 'What do you wear on special days?'] },
  { title: 'Weekends', questions: ['What did you do last weekend?', 'What is your perfect weekend?', 'Do you prefer busy or quiet weekends?'] },
  { title: 'Childhood', questions: ['Where did you grow up?', 'What games did you play as a child?', 'What is your best childhood memory?'] },
  { title: 'Cities and villages', questions: ['Do you prefer living in a city or a village?', 'What is good about life in a small town?', 'Which city in Uzbekistan do you like most?'] },
  { title: 'Learning new skills', questions: ['What skill did you learn recently?', 'Do you prefer learning online or in a classroom?', 'What skill do you want to learn next?'] },
  { title: 'Money and saving', questions: ['Do you save money?', 'What is something worth spending money on?', 'Should children get pocket money?'] },
  { title: 'Sleep', questions: ['How many hours do you usually sleep?', 'Do you sleep during the day?', 'What do you do when you cannot sleep?'] },
  { title: 'Gifts', questions: ['What is the best gift you have received?', 'Do you like giving gifts?', 'Is it better to give money or a present?'] },
  { title: 'Neighbours', questions: ['Do you know your neighbours?', 'What makes a good neighbour?', 'Do people in your area help each other?'] },
  { title: 'Your goals for this year', questions: ['What is one goal you have this year?', 'What is stopping you?', 'What score or level do you want in English?'] },
];

const TZ = 'Asia/Tashkent';

/** Toshkent kuni "YYYY-MM-DD" ko'rinishida. */
function tashkentDate(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function tashkentHourMinute(now: Date): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(now);
  const get = (t: string) => parseInt(parts.find((p) => p.type === t)?.value || '0', 10);
  return { hour: get('hour'), minute: get('minute') };
}

/** Sanaga bog'liq barqaror tanlov: bir kun ichida hamma joyda bir xil mavzu. */
export function topicForDate(dateStr: string): SpeakingTopic {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dayNumber = Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  return SPEAKING_TOPICS[((dayNumber % SPEAKING_TOPICS.length) + SPEAKING_TOPICS.length) % SPEAKING_TOPICS.length];
}

export function speakingHourStart(): number {
  const h = getSettingIntSync('prime_time_hour');
  return Number.isInteger(h) && h >= 0 && h <= 23 ? h : 20;
}

export interface SpeakingHourInfo {
  hour: number;
  live: boolean;
  /** Boshlanishigacha qolgan daqiqalar (jonli bo'lsa 0). */
  startsInMinutes: number;
  date: string;
  topic: SpeakingTopic;
}

export function getSpeakingHourInfo(now: Date = new Date(), hour: number = speakingHourStart()): SpeakingHourInfo {
  const { hour: h, minute } = tashkentHourMinute(now);
  const live = h === hour;
  const minutesNow = h * 60 + minute;
  const start = hour * 60;
  // Bugungi soat o'tib ketgan bo'lsa, ertangisigacha hisoblanadi.
  const startsInMinutes = live ? 0 : (start - minutesNow + 24 * 60) % (24 * 60);
  // Bugungi soat o'tgan bo'lsa, ko'rsatiladigan mavzu — ertangi soatniki.
  const passed = !live && minutesNow >= start;
  const date = tashkentDate(passed ? new Date(now.getTime() + 24 * 3_600_000) : now);
  return { hour, live, startsInMinutes, date, topic: topicForDate(date) };
}
