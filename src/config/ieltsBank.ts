export interface Part1Topic {
  topic: string;
  questions: string[];
}

export interface Part2Card {
  cue: string;
  bullets: string[];
  rounding: string[];
}

export interface Part3Theme {
  theme: string;
  questions: string[];
}

export interface IeltsSet {
  id: string;
  title: string;
  part1: Part1Topic[];
  part2: Part2Card;
  part3: Part3Theme[];
}

export interface ScriptStep {
  i: number;
  part: number;
  kind: 'frame' | 'question' | 'cue' | 'rounding' | 'closing';
  say: string;
  cardSay?: string;
  card?: { cue: string; bullets: string[] } | null;
  startSay?: string;
  prepSec?: number;
  maxSec: number;
}

const getOpening = (examinerName: string = 'Sarah Jenkins') => [
  `Good day. My name is ${examinerName}. Can you tell me your full name, please?`,
  "And what can I call you?",
  "Can you tell me where you're from?",
];

const PART1_LEAD = "Now, in this first part, I'd like to ask you some questions about yourself.";

const PART2_FRAME =
  "Now, I'm going to give you a topic, and I'd like you to talk about it for one to two minutes. " +
  "Before you talk, you'll have one minute to think about what you're going to say. " +
  "You can make some notes if you wish. Do you understand?";

const PART2_START = "All right? Remember, you have one to two minutes for this. Don't worry if I stop you. I'll tell you when the time is up. Can you start speaking now, please?";

const PART2_ROUND_LEAD = "Thank you.";

const CLOSING = "Thank you. That is the end of the speaking test.";

export const TIMING = {
  frame: 20,
  part1: 35,
  part2Prep: 60,
  part2Talk: 120,
  part2Round: 25,
  part3: 60,
};

export const SETS: IeltsSet[] = [
  {
    id: 'hometown',
    title: 'Hometown and places',
    part1: [
      {
        topic: 'Home',
        questions: [
          "Let's talk about your home. Do you live in a house or a flat?",
          "How long have you lived there?",
          "What is your favourite room in your home?",
          "Is there anything you would like to change about where you live?",
        ],
      },
      {
        topic: 'Hometown',
        questions: [
          "Now let's move on to your hometown. Where is your hometown?",
          "What is it known for?",
          "Do you think it is a good place for young people to live?",
          "Has your hometown changed much in recent years?",
        ],
      },
      {
        topic: 'Weather',
        questions: [
          "Let's talk about the weather. What is the weather usually like where you live?",
          "Which season do you prefer?",
          "Does the weather affect how you feel?",
          "Do you check the weather forecast before you go out?",
        ],
      },
    ],
    part2: {
      cue: "Describe a place in your hometown that you like to visit.",
      bullets: [
        "where this place is",
        "how often you go there",
        "what you do when you are there",
        "and explain why you like this place.",
      ],
      rounding: ["Do you go there alone or with other people?"],
    },
    part3: [
      {
        theme: 'Public places',
        questions: [
          "We've been talking about a place in your hometown, and I'd like to discuss one or two more general questions related to this. Why do you think public spaces are important in a city?",
          "Who should be responsible for looking after public places — the government or local people?",
          "What kinds of public places are most popular with young people in your country?",
        ],
      },
      {
        theme: 'Cities and change',
        questions: [
          "Let's consider how cities change. How have cities in your country changed over the last twenty years?",
          "Do you think small towns will disappear in the future?",
          "What problems can rapid growth cause for a city?",
        ],
      },
    ],
  },
  {
    id: 'work_study',
    title: 'Work and study',
    part1: [
      {
        topic: 'Work or studies',
        questions: [
          "Let's talk about what you do. Do you work, or are you a student?",
          "Why did you choose that job or that subject?",
          "What is the most difficult part of it?",
          "Would you like to change to something else in the future?",
        ],
      },
      {
        topic: 'Daily routine',
        questions: [
          "Now let's talk about your daily routine. What time do you usually get up?",
          "Which part of the day are you most productive?",
          "Do you prefer to plan your day or take it as it comes?",
          "Has your routine changed in the last year?",
        ],
      },
      {
        topic: 'Computers',
        questions: [
          "Let's move on to computers. How often do you use a computer?",
          "What do you mainly use it for?",
          "Did you learn to use a computer at school?",
          "Could you manage your work or studies without one?",
        ],
      },
    ],
    part2: {
      cue: "Describe a skill you learned that has been useful for your work or studies.",
      bullets: [
        "what the skill is",
        "when and how you learned it",
        "how difficult it was to learn",
        "and explain why it has been useful to you.",
      ],
      rounding: ["Do you still use this skill every day?"],
    },
    part3: [
      {
        theme: 'Learning skills',
        questions: [
          "We've been talking about a useful skill, and I'd like to discuss one or two more general questions related to this. Do you think schools teach the skills that people actually need at work?",
          "Is it better to learn a practical skill from a teacher or on your own?",
          "Why do some people find it hard to learn new skills as adults?",
        ],
      },
      {
        theme: 'The future of work',
        questions: [
          "Let's think about the future of work. How do you think jobs will change in the next twenty years?",
          "Should employers pay for their staff to train in new skills?",
          "Do you think people will change careers more often than they did in the past?",
        ],
      },
    ],
  },
  {
    id: 'free_time',
    title: 'Free time and hobbies',
    part1: [
      {
        topic: 'Work or studies',
        questions: [
          "Let's talk about what you do. Do you work, or are you a student?",
          "What do you enjoy most about it?",
          "Do you work better in the morning or later in the day?",
          "Is it something you see yourself doing in five years' time?",
        ],
      },
      {
        topic: 'Music',
        questions: [
          "Now let's move on to music. What kind of music do you listen to?",
          "When do you usually listen to music?",
          "Have you ever learned to play an instrument?",
          "Is music important in your country's culture?",
        ],
      },
      {
        topic: 'Sport and exercise',
        questions: [
          "Let's talk about exercise. Do you do any kind of sport or exercise?",
          "Did you play sport when you were at school?",
          "Do you prefer watching sport or taking part in it?",
          "Is it easy to stay fit where you live?",
        ],
      },
    ],
    part2: {
      cue: "Describe an activity you enjoy doing in your free time.",
      bullets: [
        "what the activity is",
        "when you started doing it",
        "who you usually do it with",
        "and explain why you enjoy it.",
      ],
      rounding: ["Would you like to do it more often?"],
    },
    part3: [
      {
        theme: 'Leisure and balance',
        questions: [
          "We've been talking about a free-time activity, and I'd like to discuss one or two more general questions related to this. Do people in your country have enough free time?",
          "Why do some people find it hard to relax?",
          "How has the way people spend their free time changed compared with their parents' generation?",
        ],
      },
      {
        theme: 'Hobbies and society',
        questions: [
          "Let's consider hobbies more broadly. Should schools give children more time for hobbies?",
          "Are expensive hobbies unfair to people who cannot afford them?",
          "Do you think hobbies can help a person's career?",
        ],
      },
    ],
  },
  {
    id: 'technology',
    title: 'Technology and communication',
    part1: [
      {
        topic: 'Where you live',
        questions: [
          "Let's talk about where you live. Do you live in a house or an apartment?",
          "Who do you live with?",
          "What is the area around your home like?",
          "Is it a good place to live?",
        ],
      },
      {
        topic: 'The internet',
        questions: [
          "Now let's move on to the internet. When did you first start using the internet?",
          "What do you mainly use it for?",
          "Do you think you spend too much time online?",
          "How do older people in your family use the internet?",
        ],
      },
      {
        topic: 'Messages',
        questions: [
          "Let's talk about messages. Do you prefer to call people or send messages?",
          "How many messages do you send in a typical day?",
          "Do you ever write letters by hand?",
          "Is it easy to understand someone's feelings in a written message?",
        ],
      },
    ],
    part2: {
      cue: "Describe a piece of technology that you find useful.",
      bullets: [
        "what it is",
        "how long you have used it",
        "how often you use it",
        "and explain why you find it useful.",
      ],
      rounding: ["Would it be difficult to live without it?"],
    },
    part3: [
      {
        theme: 'Technology and daily life',
        questions: [
          "We've been talking about a useful piece of technology, and I'd like to discuss one or two more general questions related to this. In what ways has technology made everyday life easier?",
          "Are there any disadvantages to depending on technology so much?",
          "Should children be given smartphones at a young age?",
        ],
      },
      {
        theme: 'Communication',
        questions: [
          "Let's think about communication. Has technology improved the way people communicate, or made it worse?",
          "Do you think face-to-face conversation will become rare in the future?",
          "How should companies protect the personal information of their users?",
        ],
      },
    ],
  },
  {
    id: 'food',
    title: 'Food and eating',
    part1: [
      {
        topic: 'Work or studies',
        questions: [
          "First, let's talk about what you do. Are you working, or are you a student?",
          "How did you become interested in that?",
          "Do you spend much of your day with other people?",
          "Would you say it is a busy job or course?",
        ],
      },
      {
        topic: 'Eating out',
        questions: [
          "Now let's move on to eating out. How often do you eat in restaurants?",
          "Who do you usually go with?",
          "What makes a restaurant good, in your opinion?",
          "Is eating out expensive in your country?",
        ],
      },
      {
        topic: 'Shopping for food',
        questions: [
          "Let's talk about food shopping. Where do you usually buy your food?",
          "Do you enjoy shopping for food?",
          "Do you make a list before you go?",
          "Have food prices changed much recently?",
        ],
      },
    ],
    part2: {
      cue: "Describe a meal you enjoyed with other people.",
      bullets: [
        "when and where you had it",
        "who you were with",
        "what you ate",
        "and explain why you enjoyed it.",
      ],
      rounding: ["Do you often eat with those people?"],
    },
    part3: [
      {
        theme: 'Food and culture',
        questions: [
          "We've been talking about a meal you enjoyed, and I'd like to discuss one or two more general questions related to this. Why do you think sharing a meal is important in many cultures?",
          "Are traditional dishes disappearing in your country?",
          "How do you feel about international fast food chains?",
        ],
      },
      {
        theme: 'Diet and health',
        questions: [
          "Let's consider health. Do people in your country eat more healthily than they did in the past?",
          "Should governments do more to encourage healthy eating?",
          "Whose responsibility is it to teach children about food — schools or parents?",
        ],
      },
    ],
  },
  {
    id: 'travel',
    title: 'Travel and holidays',
    part1: [
      {
        topic: 'Where you live',
        questions: [
          "Let's start with where you live. Have you lived there for a long time?",
          "What do you like most about your home?",
          "Is there much to do in your neighbourhood?",
          "Would you like to move somewhere else one day?",
        ],
      },
      {
        topic: 'Holidays',
        questions: [
          "Now let's move on to holidays. When do you usually take a holiday?",
          "Do you plan holidays in advance?",
          "What do you like doing on holiday?",
          "Do you take many photographs when you travel?",
        ],
      },
      {
        topic: 'Transport',
        questions: [
          "Let's talk about transport in your area. How do you get to work or college?",
          "Is public transport good where you live?",
          "Is traffic a problem in your city?",
          "How could transport be improved?",
        ],
      },
    ],
    part2: {
      cue: "Describe a journey that you remember well.",
      bullets: [
        "where you went",
        "who you travelled with",
        "what happened during the journey",
        "and explain why you remember it well.",
      ],
      rounding: ["Would you make the same journey again?"],
    },
    part3: [
      {
        theme: 'Tourism',
        questions: [
          "We've been talking about a memorable journey, and I'd like to discuss one or two more general questions related to this. What are the benefits of travelling to other countries?",
          "Does tourism always help the local people of a place?",
          "How has the way people travel changed in the last thirty years?",
        ],
      },
      {
        theme: 'Transport and the environment',
        questions: [
          "Let's think about the environment. Should governments make air travel more expensive to protect the environment?",
          "How can cities encourage people to use public transport?",
          "Do you think self-driving cars will be common in the future?",
        ],
      },
    ],
  },
  {
    id: 'people',
    title: 'People and relationships',
    part1: [
      {
        topic: 'Work or studies',
        questions: [
          "Let's begin with what you do. Do you have a job, or are you studying?",
          "What made you choose it?",
          "Is it something you would recommend to a friend?",
          "How do you usually spend the first hour of your day?",
        ],
      },
      {
        topic: 'Family',
        questions: [
          "Now let's move on to family. Do you have a large family?",
          "How often does your family get together?",
          "Who are you closest to in your family?",
          "Are families in your country as close as they used to be?",
        ],
      },
      {
        topic: 'Neighbours',
        questions: [
          "Let's talk about neighbours. Do you know your neighbours well?",
          "What makes a good neighbour?",
          "Do neighbours help each other where you live?",
          "Would you like to live in a friendlier neighbourhood?",
        ],
      },
    ],
    part2: {
      cue: "Describe a person who has had an important influence on you.",
      bullets: [
        "who this person is",
        "how you know them",
        "what kind of person they are",
        "and explain how they have influenced you.",
      ],
      rounding: ["Do you still see this person often?"],
    },
    part3: [
      {
        theme: 'Role models',
        questions: [
          "We've been talking about someone who influenced you, and I'd like to discuss one or two more general questions related to this. Who are the most common role models for young people in your country?",
          "Do you think famous people have a responsibility to behave well?",
          "Can a person be influenced more by their friends than by their family?",
        ],
      },
      {
        theme: 'Community',
        questions: [
          "Let's consider communities. Are people today less connected to their local community than in the past?",
          "What can be done to bring people in a neighbourhood closer together?",
          "Do you think city life makes people more independent or more lonely?",
        ],
      },
    ],
  },
  {
    id: 'learning',
    title: 'Learning and languages',
    part1: [
      {
        topic: 'Work or studies',
        questions: [
          "Let's talk about what you do. Do you work, or are you a student?",
          "Is it what you expected it to be?",
          "Which part of it takes most of your time?",
          "Do you plan to continue with it?",
        ],
      },
      {
        topic: 'English',
        questions: [
          "Now let's move on to English. How long have you been learning English?",
          "What is the hardest part of learning it?",
          "How do you practise speaking?",
          "How will English be useful to you in the future?",
        ],
      },
      {
        topic: 'Reading',
        questions: [
          "Let's talk about reading. Do you enjoy reading?",
          "What kind of things do you read?",
          "Do you prefer paper books or reading on a screen?",
          "Did you read a lot as a child?",
        ],
      },
    ],
    part2: {
      cue: "Describe a time when you learned something new outside of school.",
      bullets: [
        "what you learned",
        "where you learned it",
        "how you learned it",
        "and explain how you felt about learning it.",
      ],
      rounding: ["Would you like to learn something similar again?"],
    },
    part3: [
      {
        theme: 'Ways of learning',
        questions: [
          "We've been talking about learning something new, and I'd like to discuss one or two more general questions related to this. Do people learn better from experience or from formal teaching?",
          "Has the internet changed the way people learn?",
          "Why do some adults stop learning new things?",
        ],
      },
      {
        theme: 'Language learning',
        questions: [
          "Let's think about languages. Why do so many people around the world learn English?",
          "Should children start learning a foreign language at primary school?",
          "Do you think translation technology will make language learning unnecessary?",
        ],
      },
    ],
  },
];

function topicTail(cue: string): string {
  const m = /^describe\s+(.+)$/i.exec(cue.trim());
  return m ? m[1] : cue;
}

export function buildScript(set: IeltsSet, mode: 'full' | 'quick' = 'full', examinerName: string = 'Sarah Jenkins'): ScriptStep[] {
  const opening = getOpening(examinerName);
  if (mode === 'quick') {
    const steps: ScriptStep[] = [];
    const push = (step: Omit<ScriptStep, 'i'>) => steps.push({ ...step, i: steps.length });

    opening.slice(0, 2).forEach((say) => push({ part: 1, kind: 'frame', say, maxSec: TIMING.frame }));

    const qList = set.part1[0]?.questions.slice(0, 3) || [];
    qList.forEach((q, i) => {
      const say = i === 0 ? `${PART1_LEAD} ${q}` : q;
      push({ part: 1, kind: 'question', say, maxSec: TIMING.part1 });
    });

    push({ part: 1, kind: 'closing', say: CLOSING, maxSec: 0 });
    return steps;
  }

  const steps: ScriptStep[] = [];
  const push = (step: Omit<ScriptStep, 'i'>) => steps.push({ ...step, i: steps.length });

  opening.forEach((say) => push({ part: 1, kind: 'frame', say, maxSec: TIMING.frame }));

  set.part1.forEach((block, b) => {
    block.questions.forEach((q, i) => {
      const say = b === 0 && i === 0 ? `${PART1_LEAD} ${q}` : q;
      push({ part: 1, kind: 'question', say, maxSec: TIMING.part1 });
    });
  });

  push({
    part: 2,
    kind: 'cue',
    say: PART2_FRAME,
    cardSay: `Here is your topic. I'd like you to describe ${topicTail(set.part2.cue)}`,
    card: { cue: set.part2.cue, bullets: set.part2.bullets },
    startSay: PART2_START,
    prepSec: TIMING.part2Prep,
    maxSec: TIMING.part2Talk,
  });

  set.part2.rounding.forEach((q, i) =>
    push({
      part: 2,
      kind: 'rounding',
      say: i === 0 ? `${PART2_ROUND_LEAD} ${q}` : q,
      maxSec: TIMING.part2Round,
    })
  );

  set.part3.forEach((block) => {
    block.questions.forEach((say) => push({ part: 3, kind: 'question', say, maxSec: TIMING.part3 }));
  });

  push({ part: 3, kind: 'closing', say: CLOSING, maxSec: 0 });

  return steps;
}

export function pickSet(excludeIds?: string | string[]): IeltsSet {
  const excludeList = Array.isArray(excludeIds)
    ? excludeIds.filter(Boolean)
    : excludeIds
    ? [excludeIds]
    : [];
  const excludeSet = new Set(excludeList);

  const available = SETS.filter((s) => !excludeSet.has(s.id));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }

  const mostRecent = excludeList[0];
  const fallbackPool = mostRecent ? SETS.filter((s) => s.id !== mostRecent) : SETS;
  return fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
}

export function getSet(id: string): IeltsSet | null {
  return SETS.find((s) => s.id === id) || null;
}

export const SET_COUNT = SETS.length;
