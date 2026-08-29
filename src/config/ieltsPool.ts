/**
 * Content pool for the IELTS Speaking mock.
 *
 * Split out from the test-building logic so the two can grow independently: this file
 * is the question bank, ieltsBank.ts is what draws a test from it.
 *
 * Previously the bank was eight fixed sets. Each one always produced a byte-identical
 * test, so the whole mock was exhausted after eight attempts. Part 1 topics are now
 * drawn independently of the Part 2 card — which is also how a real examiner works —
 * and the questions within a topic are sampled too, so repeating a card does not mean
 * repeating a test.
 */

export interface Part1Topic {
  topic: string;
  /**
   * What the topic is called when the examiner moves onto it: "your home", "what you
   * do". The connector in front of it depends on where the topic falls, so only the
   * subject is stored — a lead reading "First, let's talk about what you do" was
   * still saying "First" when the topic came third.
   *
   * The transition used to be glued to the front of `questions[0]`. Questions are
   * sampled, so it was as likely to arrive third as first — "Now let's move on to
   * eating out" asked after two questions about eating out — and as likely not to be
   * asked at all.
   */
  subject: string;
  /**
   * Topics covering the same ground. Two topics from one group are never drawn into
   * the same test: "Home" and "Where you live" asked one after the other is the same
   * topic twice.
   */
  group?: string;
  /**
   * True for the home / work / study topics. The real test always opens Part 1 with
   * one of these before moving to anything else.
   */
  opener?: boolean;
  /**
   * The plain question the examiner opens this topic with, always asked first. Drawn
   * from the same list as the rest, it could arrive third — the examiner asking what
   * is missing from your hometown before asking where your hometown is.
   */
  opening: string;
  /**
   * The follow-ups, two of which are drawn. Self-contained: each is sampled on its
   * own, so none may depend on another having been asked.
   */
  questions: string[];
}

export interface Part2Card {
  cue: string;
  bullets: string[];
  rounding: string[];
}

export interface Part3Theme {
  theme: string;
  /**
   * Spoken before this theme's first question, when it is not the first theme. The
   * examiner names the shift; without it the discussion changes subject mid-flow with
   * no signal. Defaulted from the theme name when the pool gives none.
   */
  lead?: string;
  questions: string[];
}

/** Part 2 and its Part 3 discussion, which must stay together: Part 3 develops the card. */
export interface TestBlock {
  id: string;
  title: string;
  part2: Part2Card;
  part3: Part3Theme[];
}

/**
 * Part 1 topics, drawn three at a time — the first always one of the openers.
 *
 * Familiar, personal subjects only. Every question stands on its own: they are sampled
 * independently, so a question whose subject was named by an earlier one ("What do you
 * mainly use it for?") arrives with nothing to refer to.
 */
export const PART1_POOL: Part1Topic[] = [
  {
    topic: "Work or studies",
    subject: "what you do",
    opener: true,
    opening: "Do you work, or are you a student?",
    questions: [
      "Why did you choose that job or that subject?",
      "What is the most difficult part of your work or your studies?",
      "What do you enjoy most about your work or your studies?",
      "Would you like to change to something else in the future?",
      "Do you work better in the morning or later in the day?",
      "Do you spend much of your working day with other people?",
      "Is your job or course busier than you expected?",
      "Would you recommend your job or your subject to a friend?",
      "Which part of your work or your studies takes most of your time?",
      "Where do you hope your work or your studies will lead?",
    ],
  },
  {
    topic: "Your home",
    subject: "your home",
    group: "place",
    opener: true,
    opening: "Do you live in a house or a flat?",
    questions: [
      "How long have you lived there?",
      "Who do you live with?",
      "What is your favourite room in your home?",
      "Is there anything you would like to change about your home?",
      "Do you spend much time at home?",
      "What is the area around your home like?",
      "Is there much to do in your neighbourhood?",
      "Would you like to move somewhere else one day?",
      "What would your ideal home be like?",
      "Do you prefer a new building or an older one?",
    ],
  },
  {
    topic: "Hometown",
    subject: "your hometown",
    group: "place",
    opener: true,
    opening: "Where is your hometown?",
    questions: [
      "What is your hometown known for?",
      "Do you think your hometown is a good place for young people to live?",
      "Has your hometown changed much in recent years?",
      "What do you like most about your hometown?",
      "Would you recommend your hometown to a visitor?",
      "Do many people move away from your hometown?",
      "What do you think is missing from your hometown?",
    ],
  },
  {
    topic: "Daily routine",
    subject: "your daily routine",
    opening: "What time do you usually get up?",
    questions: [
      "How do you usually spend the first hour of your day?",
      "Which part of the day are you most productive?",
      "Do you prefer to plan your day or take it as it comes?",
      "Has your routine changed in the last year?",
      "Do you keep to the same routine every day?",
      "Is there anything about your routine you would like to change?",
    ],
  },
  {
    topic: "Free time",
    subject: "your free time",
    opening: "What do you usually do in your free time?",
    questions: [
      "Do you have more free time now than you used to?",
      "Do you prefer to spend your free time alone or with other people?",
      "Is there a hobby you would like to take up?",
      "How do you usually relax at the end of a long day?",
      "Do you spend your free time mostly indoors or outdoors?",
    ],
  },
  {
    topic: "Weather",
    subject: "the weather",
    opening: "What is the weather usually like where you live?",
    questions: [
      "Which season do you prefer?",
      "Does the weather affect how you feel?",
      "Do you check the weather forecast before you go out?",
      "Is the weather ever a problem where you live?",
      "Do you like rainy days?",
      "Has the weather changed since you were a child?",
      "What do people in your country do in very hot weather?",
    ],
  },
  {
    topic: "Computers",
    subject: "computers",
    group: "tech",
    opening: "How often do you use a computer?",
    questions: [
      "What do you mainly use a computer for?",
      "Did you learn to use a computer at school?",
      "When did you first use a computer?",
      "Could you manage your work or your studies without a computer?",
      "Do you use a computer more for work or for fun?",
      "Do you think children should use computers at school?",
    ],
  },
  {
    topic: "The internet",
    subject: "the internet",
    group: "tech",
    opening: "What do you mainly use the internet for?",
    questions: [
      "When did you first start using the internet?",
      "How many hours a day are you online?",
      "Do you think you spend too much time online?",
      "Do you buy things online?",
      "How do older people in your family use the internet?",
      "Has the internet changed how you keep in touch with people?",
    ],
  },
  {
    topic: "Messages",
    subject: "messages",
    group: "tech",
    opening: "Do you prefer to call people or send them messages?",
    questions: [
      "How many messages do you send in a typical day?",
      "How quickly do you usually reply to a message?",
      "Do you ever write letters by hand?",
      "Do you write many emails?",
      "Is it easy to understand someone's feelings in a written message?",
      "Have you ever misunderstood a written message?",
    ],
  },
  {
    topic: "Music",
    subject: "music",
    opening: "What kind of music do you listen to?",
    questions: [
      "When do you usually listen to music?",
      "Have you ever learned to play an instrument?",
      "Has your taste in music changed over the years?",
      "Do you ever go to live performances?",
      "Is music important in your country's culture?",
      "Is traditional music popular among young people in your country?",
    ],
  },
  {
    topic: "Sport and exercise",
    subject: "sport and exercise",
    opening: "Do you do any kind of sport or exercise?",
    questions: [
      "Did you play any sport when you were at school?",
      "Do you prefer watching sport or taking part in it?",
      "How much exercise do you get in a normal week?",
      "Do you prefer team sports or individual ones?",
      "Is it easy to stay fit where you live?",
      "Are sports facilities easy to find where you live?",
    ],
  },
  {
    topic: "Eating out",
    subject: "eating out",
    group: "food",
    opening: "How often do you eat in restaurants?",
    questions: [
      "Who do you usually go to a restaurant with?",
      "What makes a restaurant good, in your opinion?",
      "Is eating out expensive in your country?",
      "What kind of restaurant do you like best?",
      "Do you prefer to eat out with a group or with one other person?",
      "Have restaurants in your country changed in recent years?",
    ],
  },
  {
    topic: "Shopping for food",
    subject: "food shopping",
    group: "food",
    opening: "Where do you usually buy your food?",
    questions: [
      "Do you enjoy shopping for food?",
      "Do you make a list before you go food shopping?",
      "Who does the food shopping in your home?",
      "Do you shop at markets or at supermarkets?",
      "Have food prices changed much recently?",
      "Has the way people buy food changed in your country?",
    ],
  },
  {
    topic: "Holidays",
    subject: "holidays",
    opening: "When do you usually take a holiday?",
    questions: [
      "When did you last take a holiday?",
      "Do you plan your holidays in advance?",
      "What do you like doing on holiday?",
      "Do you prefer holidays by the sea or in the mountains?",
      "Do you take many photographs when you travel?",
      "Would you rather have one long holiday or several short ones?",
    ],
  },
  {
    topic: "Transport",
    subject: "transport in your area",
    opening: "How do you get to work or college?",
    questions: [
      "Is public transport good where you live?",
      "Is traffic a problem in your city?",
      "How could transport in your city be improved?",
      "Do you enjoy driving?",
      "How long is your journey to work or college?",
      "Do you prefer to travel by bus or on foot?",
    ],
  },
  {
    topic: "Family",
    subject: "your family",
    opening: "Do you have a large family?",
    questions: [
      "How often does your family get together?",
      "Who are you closest to in your family?",
      "How often do you see your relatives?",
      "Do families in your country usually live near each other?",
      "Are families in your country as close as they used to be?",
      "What do you and your family enjoy doing together?",
    ],
  },
  {
    topic: "Neighbours",
    subject: "your neighbours",
    opening: "Do you know your neighbours well?",
    questions: [
      "What makes a good neighbour, in your opinion?",
      "Do neighbours help each other where you live?",
      "Have you ever helped a neighbour?",
      "Is it common to be friendly with neighbours in your country?",
      "Would you like to live in a friendlier neighbourhood?",
    ],
  },
  {
    topic: "English",
    subject: "learning English",
    opening: "How long have you been learning English?",
    questions: [
      "Why did you start learning English?",
      "Which part of English do you find hardest?",
      "How do you practise speaking English?",
      "Do you get many chances to speak English?",
      "How do you practise English outside your lessons?",
      "How will English be useful to you in the future?",
    ],
  },
  {
    topic: "Reading",
    subject: "reading",
    opening: "Do you enjoy reading?",
    questions: [
      "What kind of things do you read?",
      "Do you prefer paper books or reading on a screen?",
      "Did you read a lot as a child?",
      "Were you read to when you were young?",
      "When do you find time to read?",
      "Would you like to read more than you do now?",
    ],
  },
];

/** Part 2 cue cards with the Part 3 discussion that follows from each. */
export const TEST_BLOCKS: TestBlock[] = [
  {
    id: "hometown",
    title: "Hometown and places",
    part2: {
      cue: "Describe a place in your hometown that you like to visit.",
      bullets: [
        "where this place is",
        "how often you go there",
        "what you do when you are there",
        "and explain why you like this place.",
      ],
      rounding: [
        "Do you go there alone or with other people?",
      ],
    },
    part3: [
      {
        theme: "Public places",
        questions: [
          "Why do you think public spaces are important in a city?",
          "Who should be responsible for looking after public places — the government or local people?",
          "What kinds of public places are most popular with young people in your country?",
        ],
      },
      {
        theme: "Cities and change",
        lead: "Let's consider how cities change.",
        questions: [
          "How have cities in your country changed over the last twenty years?",
          "Do you think small towns will disappear in the future?",
          "What problems can rapid growth cause for a city?",
        ],
      },
    ],
  },
  {
    id: "work_study",
    title: "Work and study",
    part2: {
      cue: "Describe a skill you learned that has been useful for your work or studies.",
      bullets: [
        "what the skill is",
        "when and how you learned it",
        "how difficult it was to learn",
        "and explain why it has been useful to you.",
      ],
      rounding: [
        "Do you still use this skill every day?",
      ],
    },
    part3: [
      {
        theme: "Learning skills",
        questions: [
          "Do you think schools teach the skills that people actually need at work?",
          "Is it better to learn a practical skill from a teacher or on your own?",
          "Why do some people find it hard to learn new skills as adults?",
        ],
      },
      {
        theme: "The future of work",
        lead: "Let's think about the future of work.",
        questions: [
          "How do you think jobs will change in the next twenty years?",
          "Should employers pay for their staff to train in new skills?",
          "Do you think people will change careers more often than they did in the past?",
        ],
      },
    ],
  },
  {
    id: "free_time",
    title: "Free time and hobbies",
    part2: {
      cue: "Describe an activity you enjoy doing in your free time.",
      bullets: [
        "what the activity is",
        "when you started doing it",
        "who you usually do it with",
        "and explain why you enjoy it.",
      ],
      rounding: [
        "Would you like to do it more often?",
      ],
    },
    part3: [
      {
        theme: "Leisure and balance",
        questions: [
          "Do people in your country have enough free time?",
          "Why do some people find it hard to relax?",
          "How has the way people spend their free time changed compared with their parents' generation?",
        ],
      },
      {
        theme: "Hobbies and society",
        lead: "Let's consider hobbies more broadly.",
        questions: [
          "Should schools give children more time for hobbies?",
          "Are expensive hobbies unfair to people who cannot afford them?",
          "Do you think hobbies can help a person's career?",
        ],
      },
    ],
  },
  {
    id: "technology",
    title: "Technology and communication",
    part2: {
      cue: "Describe a piece of technology that you find useful.",
      bullets: [
        "what it is",
        "how long you have used it",
        "how often you use it",
        "and explain why you find it useful.",
      ],
      rounding: [
        "Would it be difficult to live without it?",
      ],
    },
    part3: [
      {
        theme: "Technology and daily life",
        questions: [
          "In what ways has technology made everyday life easier?",
          "Are there any disadvantages to depending on technology so much?",
          "Should children be given smartphones at a young age?",
        ],
      },
      {
        theme: "Communication",
        lead: "Let's think about communication.",
        questions: [
          "Has technology improved the way people communicate, or made it worse?",
          "Do you think face-to-face conversation will become rare in the future?",
          "How should companies protect the personal information of their users?",
        ],
      },
    ],
  },
  {
    id: "food",
    title: "Food and eating",
    part2: {
      cue: "Describe a meal you enjoyed with other people.",
      bullets: [
        "when and where you had it",
        "who you were with",
        "what you ate",
        "and explain why you enjoyed it.",
      ],
      rounding: [
        "Do you often eat with those people?",
      ],
    },
    part3: [
      {
        theme: "Food and culture",
        questions: [
          "Why do you think sharing a meal is important in many cultures?",
          "Are traditional dishes disappearing in your country?",
          "How do you feel about international fast food chains?",
        ],
      },
      {
        theme: "Diet and health",
        lead: "Let's consider health.",
        questions: [
          "Do people in your country eat more healthily than they did in the past?",
          "Should governments do more to encourage healthy eating?",
          "Whose responsibility is it to teach children about food — schools or parents?",
        ],
      },
    ],
  },
  {
    id: "travel",
    title: "Travel and holidays",
    part2: {
      cue: "Describe a journey that you remember well.",
      bullets: [
        "where you went",
        "who you travelled with",
        "what happened during the journey",
        "and explain why you remember it well.",
      ],
      rounding: [
        "Would you make the same journey again?",
      ],
    },
    part3: [
      {
        theme: "Tourism",
        questions: [
          "What are the benefits of travelling to other countries?",
          "Does tourism always help the local people of a place?",
          "How has the way people travel changed in the last thirty years?",
        ],
      },
      {
        theme: "Transport and the environment",
        lead: "Let's think about the environment.",
        questions: [
          "Should governments make air travel more expensive to protect the environment?",
          "How can cities encourage people to use public transport?",
          "Do you think self-driving cars will be common in the future?",
        ],
      },
    ],
  },
  {
    id: "people",
    title: "People and relationships",
    part2: {
      cue: "Describe a person who has had an important influence on you.",
      bullets: [
        "who this person is",
        "how you know them",
        "what kind of person they are",
        "and explain how they have influenced you.",
      ],
      rounding: [
        "Do you still see this person often?",
      ],
    },
    part3: [
      {
        theme: "Role models",
        questions: [
          "Who are the most common role models for young people in your country?",
          "Do you think famous people have a responsibility to behave well?",
          "Can a person be influenced more by their friends than by their family?",
        ],
      },
      {
        theme: "Community",
        lead: "Let's consider communities.",
        questions: [
          "Are people today less connected to their local community than in the past?",
          "What can be done to bring people in a neighbourhood closer together?",
          "Do you think city life makes people more independent or more lonely?",
        ],
      },
    ],
  },
  {
    id: "learning",
    title: "Learning and languages",
    part2: {
      cue: "Describe a time when you learned something new outside of school.",
      bullets: [
        "what you learned",
        "where you learned it",
        "how you learned it",
        "and explain how you felt about learning it.",
      ],
      rounding: [
        "Would you like to learn something similar again?",
      ],
    },
    part3: [
      {
        theme: "Ways of learning",
        questions: [
          "Do people learn better from experience or from formal teaching?",
          "Has the internet changed the way people learn?",
          "Why do some adults stop learning new things?",
        ],
      },
      {
        theme: "Language learning",
        lead: "Let's think about languages.",
        questions: [
          "Why do so many people around the world learn English?",
          "Should children start learning a foreign language at primary school?",
          "Do you think translation technology will make language learning unnecessary?",
        ],
      },
    ],
  },
  {
    id: "skill_learned",
    title: "A skill and how it is learned",
    part2: {
      cue: "Describe a skill you have learned that you are pleased with.",
      bullets: [
        "what the skill is",
        "when and how you learned it",
        "how difficult you found it",
        "and explain why you are pleased with it.",
      ],
      rounding: [
        "Do you still use this skill regularly?",
      ],
    },
    part3: [
      {
        theme: "Learning as an adult",
        questions: [
          "Why do you think some adults find it harder to learn new skills than children do?",
          "Should employers pay for their staff to learn new skills?",
          "What kinds of skills are becoming more valuable in your country?",
        ],
      },
      {
        theme: "Teaching and practice",
        questions: [
          "Is it better to learn a practical skill from a teacher or on your own?",
          "How much does regular practice matter compared with natural talent?",
          "Do you think schools spend enough time on practical skills?",
        ],
      },
    ],
  },
  {
    id: "helpful_person",
    title: "Help and the people who give it",
    part2: {
      cue: "Describe someone who helped you at an important moment.",
      bullets: [
        "who this person is",
        "what the situation was",
        "what they did to help you",
        "and explain how you felt about it.",
      ],
      rounding: [
        "Have you been able to help that person in return?",
      ],
    },
    part3: [
      {
        theme: "Helping others",
        questions: [
          "Why do you think some people are more willing to help strangers than others?",
          "Is it easier to ask for help now than it was in the past?",
          "Should schools teach children how to help people in their community?",
        ],
      },
      {
        theme: "Support in society",
        questions: [
          "Who should be mainly responsible for helping people in difficulty \u2014 families, or the state?",
          "How has the way people help each other changed in your country?",
          "Do you think city life makes people less willing to help?",
        ],
      },
    ],
  },
  {
    id: "memorable_journey",
    title: "Journeys and how people travel",
    part2: {
      cue: "Describe a journey you remember well.",
      bullets: [
        "where you went",
        "who you travelled with",
        "what happened during the journey",
        "and explain why you remember it.",
      ],
      rounding: [
        "Would you make the same journey again?",
      ],
    },
    part3: [
      {
        theme: "Why people travel",
        questions: [
          "Why do you think travel has become so popular in recent decades?",
          "Do people learn more from travelling than from reading about a place?",
          "What effect does tourism have on small towns?",
        ],
      },
      {
        theme: "Transport and the future",
        questions: [
          "How do you think people will travel long distances in fifty years?",
          "Should governments make air travel more expensive to protect the environment?",
          "Is the journey itself as important as the destination?",
        ],
      },
    ],
  },
  {
    id: "useful_object",
    title: "Possessions and what makes them useful",
    part2: {
      cue: "Describe an object you own that you find particularly useful.",
      bullets: [
        "what the object is",
        "how long you have had it",
        "how often you use it",
        "and explain why it is so useful to you.",
      ],
      rounding: [
        "Would it be easy to replace?",
      ],
    },
    part3: [
      {
        theme: "Owning things",
        questions: [
          "Do you think people own more possessions than they need?",
          "Why are some people attached to objects they rarely use?",
          "Has advertising changed what people consider necessary?",
        ],
      },
      {
        theme: "Quality and repair",
        questions: [
          "Are products built to last as well as they used to be?",
          "Why do many people replace things rather than repair them?",
          "Should manufacturers be required to make products repairable?",
        ],
      },
    ],
  },
  {
    id: "quiet_place",
    title: "Quiet places and busy lives",
    part2: {
      cue: "Describe a quiet place you like to spend time in.",
      bullets: [
        "where this place is",
        "how often you go there",
        "what you do when you are there",
        "and explain why you find it calming.",
      ],
      rounding: [
        "Is it easy to find quiet places where you live?",
      ],
    },
    part3: [
      {
        theme: "Noise and cities",
        questions: [
          "Why is noise a growing problem in modern cities?",
          "What could city authorities do to create more quiet spaces?",
          "Do people in your country value quiet as much as they used to?",
        ],
      },
      {
        theme: "Rest and wellbeing",
        questions: [
          "How important is it for people to spend time alone?",
          "Do you think people find it harder to relax than in the past?",
          "What role does nature play in helping people rest?",
        ],
      },
    ],
  },
  {
    id: "celebration",
    title: "Celebrations and traditions",
    part2: {
      cue: "Describe a celebration you enjoyed taking part in.",
      bullets: [
        "what the occasion was",
        "where it took place",
        "who was there with you",
        "and explain why you enjoyed it.",
      ],
      rounding: [
        "Do you celebrate this occasion every year?",
      ],
    },
    part3: [
      {
        theme: "Traditions",
        questions: [
          "Why do you think traditional celebrations matter to people?",
          "Have celebrations in your country changed over the last generation?",
          "Is it a problem when younger people lose interest in old traditions?",
        ],
      },
      {
        theme: "Cost and commercialisation",
        questions: [
          "Do you think celebrations have become too commercial?",
          "Should families feel pressure to spend a lot on special occasions?",
          "How do people celebrate when money is short?",
        ],
      },
    ],
  },
  {
    id: "difficult_decision",
    title: "Decisions and how people make them",
    part2: {
      cue: "Describe a difficult decision you had to make.",
      bullets: [
        "what the decision was",
        "what the choices were",
        "how long it took you to decide",
        "and explain how you finally made up your mind.",
      ],
      rounding: [
        "Do you think you made the right choice?",
      ],
    },
    part3: [
      {
        theme: "Making choices",
        questions: [
          "Do you think people make better decisions alone or with advice from others?",
          "Why do some people find decisions so much harder than others?",
          "Has having more choice made life easier or more difficult?",
        ],
      },
      {
        theme: "Decisions and age",
        questions: [
          "Should young people make important decisions for themselves?",
          "At what age do you think a person is ready to choose a career?",
          "Do older people generally make wiser decisions?",
        ],
      },
    ],
  },
  {
    id: "film_show",
    title: "Films, programmes and what people watch",
    part2: {
      cue: "Describe a film or television programme you enjoyed.",
      bullets: [
        "what it was about",
        "when and where you watched it",
        "who you watched it with",
        "and explain why you enjoyed it.",
      ],
      rounding: [
        "Would you recommend it to other people?",
      ],
    },
    part3: [
      {
        theme: "Watching habits",
        questions: [
          "How have people's viewing habits changed in the last ten years?",
          "Do you think watching films is a good way to learn about other cultures?",
          "Are people watching less television than before?",
        ],
      },
      {
        theme: "Media and society",
        questions: [
          "Should films made for children be more strictly controlled?",
          "Do films influence the way people behave, in your opinion?",
          "Why do some stories remain popular for generations?",
        ],
      },
    ],
  },
  {
    id: "childhood_memory",
    title: "Childhood and how it shapes people",
    part2: {
      cue: "Describe a happy memory from your childhood.",
      bullets: [
        "what the memory is",
        "how old you were",
        "who else was involved",
        "and explain why you remember it so clearly.",
      ],
      rounding: [
        "Do you talk about this memory with your family?",
      ],
    },
    part3: [
      {
        theme: "Growing up",
        questions: [
          "How different is childhood today from childhood a generation ago?",
          "Do children have enough freedom to play in your country?",
          "What makes a childhood a happy one?",
        ],
      },
      {
        theme: "Memory",
        questions: [
          "Why do people remember some events clearly and forget others?",
          "Are childhood memories always accurate, in your view?",
          "Should families keep records such as photographs and letters?",
        ],
      },
    ],
  },
  {
    id: "app_website",
    title: "Technology people use every day",
    part2: {
      cue: "Describe an app or a website that you use often.",
      bullets: [
        "what it is",
        "how you first found it",
        "what you use it for",
        "and explain why it is useful to you.",
      ],
      rounding: [
        "Could you manage without it?",
      ],
    },
    part3: [
      {
        theme: "Daily technology",
        questions: [
          "Which everyday task has technology changed the most?",
          "Do you think people rely on their phones too much?",
          "How do older people in your country cope with new technology?",
        ],
      },
      {
        theme: "Data and trust",
        questions: [
          "Should companies be allowed to collect information about their users?",
          "How can people judge whether information online is reliable?",
          "Do you think technology will make life simpler or more complicated?",
        ],
      },
    ],
  },
  {
    id: "team_work",
    title: "Working with other people",
    part2: {
      cue: "Describe a time when you worked together with other people.",
      bullets: [
        "what the task was",
        "who you worked with",
        "what your own part was",
        "and explain how well it went.",
      ],
      rounding: [
        "Do you prefer working in a group or alone?",
      ],
    },
    part3: [
      {
        theme: "Teams and cooperation",
        questions: [
          "What makes a group of people work well together?",
          "Why do some teams fail even when the members are capable?",
          "Should schools give more group projects than individual work?",
        ],
      },
      {
        theme: "Leadership",
        questions: [
          "What qualities does a good leader need?",
          "Are leaders born, or can leadership be taught?",
          "Is it harder to lead a team when everyone works remotely?",
        ],
      },
    ],
  },
  {
    id: "natural_place",
    title: "The natural world",
    part2: {
      cue: "Describe a natural place you have visited.",
      bullets: [
        "where it is",
        "when you went there",
        "what you saw or did",
        "and explain how it made you feel.",
      ],
      rounding: [
        "Would you like to go back?",
      ],
    },
    part3: [
      {
        theme: "Nature and people",
        questions: [
          "Why do people feel better after spending time in nature?",
          "Are children in your country losing contact with the natural world?",
          "How could cities bring more nature into daily life?",
        ],
      },
      {
        theme: "Protecting places",
        questions: [
          "Should popular natural places limit the number of visitors?",
          "Who should pay to protect national parks?",
          "What is the biggest threat to natural areas in your country?",
        ],
      },
    ],
  },
  {
    id: "gift",
    title: "Giving and receiving",
    part2: {
      cue: "Describe a gift you gave or received that meant a lot.",
      bullets: [
        "what the gift was",
        "who gave it or received it",
        "what the occasion was",
        "and explain why it meant so much.",
      ],
      rounding: [
        "Do you find it easy to choose gifts for people?",
      ],
    },
    part3: [
      {
        theme: "Giving gifts",
        questions: [
          "Why do people give gifts in your culture?",
          "Is it the thought or the value of a gift that matters more?",
          "Have gift-giving customs changed in recent years?",
        ],
      },
      {
        theme: "Generosity",
        questions: [
          "Do you think wealthy people have a duty to give to others?",
          "Is it better to give money or to give your time?",
          "How can children be taught to be generous?",
        ],
      },
    ],
  },
  {
    id: "goal_future",
    title: "Plans and ambitions",
    part2: {
      cue: "Describe something you would like to achieve in the next few years.",
      bullets: [
        "what it is",
        "why you want to achieve it",
        "what you have already done towards it",
        "and explain what might make it difficult.",
      ],
      rounding: [
        "Have you told other people about this plan?",
      ],
    },
    part3: [
      {
        theme: "Ambition",
        questions: [
          "Do you think young people today are more ambitious than their parents were?",
          "Is it healthy to have very high ambitions?",
          "What helps a person keep going when progress is slow?",
        ],
      },
      {
        theme: "Work and success",
        questions: [
          "How do people in your country define a successful life?",
          "Is financial success the most common measure of achievement?",
          "Should schools do more to help students set goals?",
        ],
      },
    ],
  },
  {
    id: "change_life",
    title: "Change and adapting to it",
    part2: {
      cue: "Describe a change in your life that turned out well.",
      bullets: [
        "what the change was",
        "when it happened",
        "how you felt at the time",
        "and explain why it turned out well.",
      ],
      rounding: [
        "Was the change your own decision?",
      ],
    },
    part3: [
      {
        theme: "Coping with change",
        questions: [
          "Why do many people resist change even when it might benefit them?",
          "Is it easier to adapt to change when you are young?",
          "How can someone prepare for a big change in their life?",
        ],
      },
      {
        theme: "Change in society",
        questions: [
          "What has been the biggest change in your country in the last twenty years?",
          "Do people generally welcome change in your culture?",
          "Is rapid change always a sign of progress?",
        ],
      },
    ],
  },
  {
    id: "advice",
    title: "Advice and guidance",
    part2: {
      cue: "Describe some good advice that someone gave you.",
      bullets: [
        "who gave you the advice",
        "what the advice was",
        "when you received it",
        "and explain how it helped you.",
      ],
      rounding: [
        "Do you often ask other people for advice?",
      ],
    },
    part3: [
      {
        theme: "Giving advice",
        questions: [
          "Why do people sometimes ignore advice that is clearly good?",
          "Is it appropriate to give advice when nobody has asked for it?",
          "Who do young people in your country turn to for guidance?",
        ],
      },
      {
        theme: "Experience and knowledge",
        questions: [
          "Do you think older people always give better advice?",
          "Can advice found online be as useful as advice from someone you know?",
          "How much can a person learn from other people's mistakes?",
        ],
      },
    ],
  },
];
