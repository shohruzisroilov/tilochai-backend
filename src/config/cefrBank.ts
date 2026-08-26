export interface CefrSet {
  id: string;
  title: string;
  part1_1: {
    questions: [string, string, string];
  };
  part1_2: {
    topic: string;
    picture1Url?: string;
    picture2Url?: string;
    picture1Alt: string;
    picture2Alt: string;
    questions: [string, string, string]; // Q4 (45s), Q5 (30s), Q6 (30s)
  };
  part2: {
    topic: string;
    pictureUrl?: string;
    pictureAlt: string;
    prompts: [string, string, string];
  };
  part3: {
    statement: string;
  };
}

export interface CefrScriptStep {
  i: number;
  part: '1.1' | '1.2' | '2' | '3' | 'intro' | 'closing';
  kind: 'frame' | 'question' | 'task' | 'closing';
  say: string;
  pictures?: {
    type: 'comparison' | 'contextual';
    pic1Url?: string;
    pic2Url?: string;
    pic1Alt?: string;
    pic2Alt?: string;
  };
  prompts?: string[];
  prepSec?: number;
  maxSec: number;
}

export const CEFR_TIMING = {
  part1_1: 30,
  part1_2_q4: 45,
  part1_2_q5: 30,
  part1_2_q6: 30,
  part2Prep: 60,
  part2Talk: 120,
  part3Prep: 60,
  part3Talk: 120,
};

export const CEFR_SETS: CefrSet[] = [
  {
    id: 'cefr_set_1',
    title: 'Education & Remote Work',
    part1_1: {
      questions: [
        'Where do you live?',
        'What do you usually do in your free time?',
        'Tell me about your favourite hobby.',
      ],
    },
    part1_2: {
      topic: 'Learning online vs Learning in a physical classroom',
      picture1Alt: 'A student studying online at home using a laptop',
      picture2Alt: 'Students sitting in a traditional classroom with a teacher at the blackboard',
      questions: [
        'Describe what you can see in these two pictures.',
        'Which way of learning do you prefer?',
        'Why do you prefer it?',
      ],
    },
    part2: {
      topic: 'Working from home',
      pictureAlt: 'A modern home office setup with desktop, notebook, and coffee',
      prompts: [
        'What are the main advantages of working from home?',
        'What problems can people face when working remotely?',
        'Do you think working from home will become more common in the future?',
      ],
    },
    part3: {
      statement:
        'Some people believe that social media has had a positive impact on society, while others believe that it has caused more problems than benefits. Discuss both sides of this argument and give your own opinion.',
    },
  },
  {
    id: 'cefr_set_2',
    title: 'City Life & Modern Technology',
    part1_1: {
      questions: [
        'Do you work or are you a student?',
        'What kind of food do you like to eat?',
        'How often do you use modern technology in your daily life?',
      ],
    },
    part1_2: {
      topic: 'Living in a big city vs Living in a quiet countryside village',
      picture1Alt: 'A bustling city street filled with modern skyscrapers and cars',
      picture2Alt: 'A peaceful green countryside village surrounded by nature',
      questions: [
        'Describe what you can see in these two pictures.',
        'Which environment do you prefer to live in?',
        'Why do you prefer it?',
      ],
    },
    part2: {
      topic: 'Artificial Intelligence and Employment',
      pictureAlt: 'A futuristic workspace showing human and robotic collaboration',
      prompts: [
        'What roles can artificial intelligence play in modern jobs?',
        'What are the potential risks of AI taking over human work?',
        'How can young people prepare for future job market changes?',
      ],
    },
    part3: {
      statement:
        'Some people argue that university education should be free for all students, while others maintain that individuals should pay for their higher education. Discuss both sides and give your opinion.',
    },
  },
  {
    id: 'cefr_set_3',
    title: 'Health, Travel & Shopping',
    part1_1: {
      questions: [
        'What is your daily morning routine?',
        'Do you enjoy travelling to new places?',
        'What is your favourite weather or season of the year?',
      ],
    },
    part1_2: {
      topic: 'Shopping online vs Shopping in a traditional mall',
      picture1Alt: 'Someone clicking to buy items on a smartphone shopping app',
      picture2Alt: 'Shoppers walking inside a brightly lit shopping mall with clothing stores',
      questions: [
        'Describe what you can see in these two pictures.',
        'Which way of shopping do you prefer?',
        'Why do you prefer it?',
      ],
    },
    part2: {
      topic: 'Healthy Living and Exercise',
      pictureAlt: 'People jogging in an outdoor park in the early morning',
      prompts: [
        'Why is it important for people to stay physically active?',
        'What obstacles prevent modern people from living a healthy lifestyle?',
        'What measures can governments take to encourage healthier habits?',
      ],
    },
    part3: {
      statement:
        'Some people think that international tourism brings only economic benefits to a country, whereas others believe it leads to cultural and environmental damage. Discuss both views and give your opinion.',
    },
  },
];

export function buildCefrScript(set: CefrSet): CefrScriptStep[] {
  const steps: CefrScriptStep[] = [];
  let i = 0;

  // Intro
  steps.push({
    i: i++,
    part: 'intro',
    kind: 'frame',
    say: "Good morning. My name is Sarah, your examiner. We are going to conduct a mock Uzbekistan National Foreign Language Certificate Speaking test. Let's begin.",
    maxSec: 0,
  });

  // Part 1.1 (A1-A2)
  set.part1_1.questions.forEach((q) => {
    steps.push({
      i: i++,
      part: '1.1',
      kind: 'question',
      say: q,
      maxSec: CEFR_TIMING.part1_1,
    });
  });

  // Part 1.2 (B1)
  set.part1_2.questions.forEach((q, idx) => {
    const maxSec = idx === 0 ? CEFR_TIMING.part1_2_q4 : CEFR_TIMING.part1_2_q5;
    steps.push({
      i: i++,
      part: '1.2',
      kind: 'question',
      say: q,
      pictures: {
        type: 'comparison',
        pic1Alt: set.part1_2.picture1Alt,
        pic2Alt: set.part1_2.picture2Alt,
      },
      maxSec,
    });
  });

  // Part 2 (B2)
  steps.push({
    i: i++,
    part: '2',
    kind: 'task',
    say: `Topic: ${set.part2.topic}. Please address the following three points:`,
    pictures: {
      type: 'contextual',
      pic1Alt: set.part2.pictureAlt,
    },
    prompts: set.part2.prompts,
    prepSec: CEFR_TIMING.part2Prep,
    maxSec: CEFR_TIMING.part2Talk,
  });

  // Part 3 (C1)
  steps.push({
    i: i++,
    part: '3',
    kind: 'task',
    say: set.part3.statement,
    prepSec: CEFR_TIMING.part3Prep,
    maxSec: CEFR_TIMING.part3Talk,
  });

  // Closing
  steps.push({
    i: i++,
    part: 'closing',
    kind: 'closing',
    say: 'Thank you. That is the end of your Uzbekistan Multilevel Speaking test.',
    maxSec: 0,
  });

  return steps;
}

export function pickCefrSet(excludeIds?: string | string[]): CefrSet {
  const excludeList = Array.isArray(excludeIds)
    ? excludeIds.filter(Boolean)
    : excludeIds
    ? [excludeIds]
    : [];
  const excludeSet = new Set(excludeList);

  const available = CEFR_SETS.filter((s) => !excludeSet.has(s.id));
  if (available.length > 0) {
    return available[Math.floor(Math.random() * available.length)];
  }
  return CEFR_SETS[Math.floor(Math.random() * CEFR_SETS.length)];
}

export function getCefrSet(id: string): CefrSet | null {
  return CEFR_SETS.find((s) => s.id === id) || null;
}
