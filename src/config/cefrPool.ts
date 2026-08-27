/**
 * Content pool for the Multilevel Speaking mock (O'zbekiston Milliy Sertifikat).
 *
 * The four parts are drawn independently, which is what makes repeats rare: three
 * fixed sets meant a candidate saw the same test on their second attempt.
 *
 * On pictures. Parts 1.2 and 2 are picture tasks in the real exam. `imageUrl` is where
 * a real image goes, and when one is present the examiner asks about "these two
 * pictures". Until then only the caption is shown and the examiner asks about "these
 * two situations" — because a full written description would be the answer to
 * "describe what you can see", which is what the previous version did.
 *
 * Captions are deliberately terse for the same reason: they name the scene, they do
 * not describe it.
 */

export interface PersonalQuestion {
  question: string;
}

export interface ComparePair {
  id: string;
  topic: string;
  left: { caption: string; imageUrl?: string };
  right: { caption: string; imageUrl?: string };
  /** Follow-ups after the compare question. Two are drawn. */
  followUps: string[];
}

export interface Part2Task {
  id: string;
  topic: string;
  scene: { caption: string; imageUrl?: string };
  prompts: [string, string, string];
}

export interface Part3Statement {
  id: string;
  statement: string;
}

/** Part 1.1 — short personal questions. Three are drawn. */
export const PERSONAL_QUESTIONS: string[] = [
  'Where do you live?',
  'Do you work, or are you a student?',
  'What do you usually do in your free time?',
  'Tell me about your favourite hobby.',
  'What kind of food do you like to eat?',
  'How often do you use technology in your daily life?',
  'What is your daily morning routine?',
  'Do you enjoy travelling to new places?',
  'What is your favourite season of the year?',
  'Who do you spend most of your free time with?',
  'How do you usually travel around your city?',
  'What kind of music do you listen to?',
  'Do you prefer spending time indoors or outdoors?',
  'How long have you been learning English?',
  'What do you usually do at the weekend?',
  'Is there a sport you enjoy watching or playing?',
  'Do you prefer to cook at home or eat out?',
  'What is the last book or film you enjoyed?',
  'How do you keep in touch with your friends?',
  'What would you like to do after finishing your studies?',
  'Do you have a favourite place in your city?',
  'How do you usually relax after a long day?',
  'What is your full name?',
  'Can you tell me a little about your family?',
  'What do you do on a typical weekday?',
  'Do you have any plans for this weekend?',
  'What subject did you enjoy most at school?',
  'How do you usually get to work or college?',
  'Do you prefer mornings or evenings?',
  'What is the weather like today where you are?',
  'Do you use social media much?',
  'What is your favourite meal of the day?',
  'Have you lived in this city all your life?',
  'Do you enjoy meeting new people?',
  'What do you do to stay healthy?',
  'Is there something new you would like to learn?',
  'How do you usually spend your holidays?',
  'Do you prefer watching films or reading books?',
  'What kind of weather do you dislike?',
  'Do you have a favourite time of year?',
];

/** Part 1.2 — compare two scenes, then answer two follow-ups. */
export const COMPARE_PAIRS: ComparePair[] = [
  {
    id: 'learning',
    topic: 'Learning online and learning in a classroom',
    left: { caption: 'Studying online at home' },
    right: { caption: 'A traditional classroom' },
    followUps: [
      'Which way of learning do you prefer?',
      'Why do you prefer it?',
      'What are the disadvantages of the one you did not choose?',
      'Which do you think suits younger children better?',
    ],
  },
  {
    id: 'city_village',
    topic: 'Living in a city and living in a village',
    left: { caption: 'A busy city centre' },
    right: { caption: 'A quiet countryside village' },
    followUps: [
      'Which environment would you rather live in?',
      'Why do you prefer it?',
      'What do people give up when they move to a city?',
      'Where would you rather raise a family?',
    ],
  },
  {
    id: 'shopping',
    topic: 'Shopping in a market and shopping online',
    left: { caption: 'A local bazaar' },
    right: { caption: 'Ordering from a phone' },
    followUps: [
      'Which do you use more often?',
      'Why do you prefer it?',
      'What might be lost if all shopping moved online?',
      'Which is better value, in your view?',
    ],
  },
  {
    id: 'travel',
    topic: 'Travelling alone and travelling in a group',
    left: { caption: 'A person travelling alone' },
    right: { caption: 'A tour group with a guide' },
    followUps: [
      'Which kind of travel appeals to you more?',
      'Why do you prefer it?',
      'What are the risks of travelling alone?',
      'Which teaches you more about a place?',
    ],
  },
  {
    id: 'work',
    topic: 'Working in an office and working from home',
    left: { caption: 'An open-plan office' },
    right: { caption: 'Working at a desk at home' },
    followUps: [
      'Which would you choose?',
      'Why do you prefer it?',
      'What do people miss when they work from home?',
      'Which is better for someone starting their first job?',
    ],
  },
  {
    id: 'transport',
    topic: 'Public transport and driving your own car',
    left: { caption: 'A crowded metro carriage' },
    right: { caption: 'Driving alone in a car' },
    followUps: [
      'Which do you use more often?',
      'Why do you prefer it?',
      'What would persuade more people to use public transport?',
      'Which is better for a large city?',
    ],
  },
  {
    id: 'freetime',
    topic: 'Spending free time on a screen and spending it outdoors',
    left: { caption: 'Watching a phone on the sofa' },
    right: { caption: 'Walking in a park' },
    followUps: [
      'Which is closer to how you spend your free time?',
      'Why is that?',
      'What effect does screen time have on young people?',
      'How could someone spend more time outdoors?',
    ],
  },
  {
    id: 'food',
    topic: 'Home-cooked food and food from a restaurant',
    left: { caption: 'A family meal at home' },
    right: { caption: 'Eating in a restaurant' },
    followUps: [
      'Which do you prefer?',
      'Why do you prefer it?',
      'Why do you think eating out has become more common?',
      'Is cooking at home a skill worth keeping?',
    ],
  },
  {
    id: 'communication',
    topic: 'Talking face to face and talking by message',
    left: { caption: 'Two friends talking in person' },
    right: { caption: 'Typing a message on a phone' },
    followUps: [
      'Which do you use more with your friends?',
      'Why is that?',
      'What gets lost in written messages?',
      'Has technology made people closer or further apart?',
    ],
  },
  {
    id: 'exercise',
    topic: 'Exercising at a gym and exercising outside',
    left: { caption: 'A gym with equipment' },
    right: { caption: 'Running outdoors' },
    followUps: [
      'Which would you choose?',
      'Why do you prefer it?',
      'What stops people from exercising regularly?',
      'Should schools do more to encourage sport?',
    ],
  },
  {
    id: "study_group",
    topic: "Studying alone and studying with others",
    left: { caption: "Studying alone at a desk" },
    right: { caption: "A study group at a table" },
    followUps: [
      "Which helps you learn more?",
      "Why do you prefer it?",
      "When is studying alone the better choice?",
      "What makes a study group work well?",
    ],
  },
  {
    id: "news",
    topic: "Reading the news and watching the news",
    left: { caption: "Reading a newspaper" },
    right: { caption: "Watching a news broadcast" },
    followUps: [
      "Which do you use more often?",
      "Why do you prefer it?",
      "Which gives a fuller picture of an event?",
      "How do you decide whether news is reliable?",
    ],
  },
  {
    id: "money",
    topic: "Paying with cash and paying by card",
    left: { caption: "Handing over banknotes" },
    right: { caption: "Paying with a phone" },
    followUps: [
      "Which do you use more often?",
      "Why do you prefer it?",
      "What are the risks of a cashless society?",
      "Who might struggle without cash?",
    ],
  },
  {
    id: "holiday_type",
    topic: "A beach holiday and a city holiday",
    left: { caption: "Resting on a beach" },
    right: { caption: "Sightseeing in a city" },
    followUps: [
      "Which would you choose?",
      "Why do you prefer it?",
      "Which is better value for money?",
      "Which teaches you more about a country?",
    ],
  },
  {
    id: "learning_lang",
    topic: "Learning a language in class and learning it abroad",
    left: { caption: "A language lesson" },
    right: { caption: "Speaking with locals abroad" },
    followUps: [
      "Which is more effective?",
      "Why do you think so?",
      "What can only be learned by living abroad?",
      "Is classroom study still necessary?",
    ],
  },
  {
    id: "work_age",
    topic: "Starting work young and studying longer",
    left: { caption: "A young apprentice at work" },
    right: { caption: "A university graduation" },
    followUps: [
      "Which path would you choose?",
      "Why do you prefer it?",
      "What does each path offer that the other does not?",
      "Which is more common in your country?",
    ],
  },
  {
    id: "books",
    topic: "Printed books and e-books",
    left: { caption: "A shelf of printed books" },
    right: { caption: "Reading on a tablet" },
    followUps: [
      "Which do you prefer?",
      "Why do you prefer it?",
      "Will printed books disappear?",
      "What do people lose when books go digital?",
    ],
  },
  {
    id: "gardening",
    topic: "Growing food and buying food",
    left: { caption: "Tending a vegetable garden" },
    right: { caption: "Choosing produce in a shop" },
    followUps: [
      "Which is more practical for you?",
      "Why do you say that?",
      "Why do fewer people grow their own food now?",
      "Should schools teach children to grow food?",
    ],
  },
  {
    id: "celebration_size",
    topic: "A large celebration and a small gathering",
    left: { caption: "A large wedding hall" },
    right: { caption: "A small family dinner" },
    followUps: [
      "Which would you rather attend?",
      "Why do you prefer it?",
      "Why are large celebrations important in some cultures?",
      "Is spending heavily on celebrations justified?",
    ],
  },
  {
    id: "housing",
    topic: "Living in a flat and living in a house",
    left: { caption: "A flat in a tower block" },
    right: { caption: "A house with a garden" },
    followUps: [
      "Which would you rather live in?",
      "Why do you prefer it?",
      "What are the drawbacks of each?",
      "Which suits a growing family better?",
    ],
  },
  {
    id: "doctor",
    topic: "Seeing a doctor in person and consulting online",
    left: { caption: "A doctor examining a patient" },
    right: { caption: "A video call with a doctor" },
    followUps: [
      "Which would you choose?",
      "Why do you prefer it?",
      "When is an online consultation not enough?",
      "Could online medicine help rural areas?",
    ],
  },
  {
    id: "shopping_mall",
    topic: "A shopping centre and a small local shop",
    left: { caption: "A large shopping centre" },
    right: { caption: "A small corner shop" },
    followUps: [
      "Which do you visit more often?",
      "Why do you prefer it?",
      "What happens to a neighbourhood when small shops close?",
      "Can small shops compete with large ones?",
    ],
  },
  {
    id: "museum",
    topic: "A guided tour and exploring on your own",
    left: { caption: "A guide leading a group" },
    right: { caption: "A visitor exploring alone" },
    followUps: [
      "Which would you choose?",
      "Why do you prefer it?",
      "What does a guide add to a visit?",
      "When is exploring alone better?",
    ],
  },
  {
    id: "pets",
    topic: "Keeping a pet and having no pet",
    left: { caption: "A family with a dog" },
    right: { caption: "A tidy home without pets" },
    followUps: [
      "Which suits your life better?",
      "Why do you say that?",
      "What do people gain from keeping animals?",
      "Should there be rules about keeping pets in flats?",
    ],
  },
  {
    id: "screen_work",
    topic: "Working on paper and working on a screen",
    left: { caption: "Writing notes by hand" },
    right: { caption: "Typing at a computer" },
    followUps: [
      "Which do you use more?",
      "Why do you prefer it?",
      "Does writing by hand help people remember better?",
      "Will paper disappear from offices?",
    ],
  },
];

/** Part 2 — talk about a topic, covering three prompts. */
export const PART2_TASKS: Part2Task[] = [
  {
    id: 'remote_work',
    topic: 'Working from home',
    scene: { caption: 'A home office' },
    prompts: [
      'What are the main advantages of working from home?',
      'What problems can people face when working remotely?',
      'Do you think working from home will become more common in the future?',
    ],
  },
  {
    id: 'ai_jobs',
    topic: 'Artificial intelligence and employment',
    scene: { caption: 'People working alongside machines' },
    prompts: [
      'What roles can artificial intelligence play in modern jobs?',
      'What are the risks of AI taking over human work?',
      'How can young people prepare for changes in the job market?',
    ],
  },
  {
    id: 'healthy_life',
    topic: 'Staying healthy in a modern city',
    scene: { caption: 'A city park at lunchtime' },
    prompts: [
      'What makes it difficult to stay healthy in a city?',
      'What habits help people stay in good health?',
      'What could a city do to make healthy living easier?',
    ],
  },
  {
    id: 'tourism',
    topic: 'Tourism in your country',
    scene: { caption: 'Visitors at a historic site' },
    prompts: [
      'What attracts visitors to your country?',
      'What problems can large numbers of tourists create?',
      'How could tourism be developed responsibly?',
    ],
  },
  {
    id: 'education_tech',
    topic: 'Technology in education',
    scene: { caption: 'A classroom with tablets' },
    prompts: [
      'How has technology changed the way people study?',
      'What is lost when lessons move onto screens?',
      'What role should teachers play as technology grows?',
    ],
  },
  {
    id: 'city_growth',
    topic: 'Growing cities',
    scene: { caption: 'New apartment blocks under construction' },
    prompts: [
      'Why are people moving to cities?',
      'What difficulties does rapid growth create?',
      'What should city planners think about first?',
    ],
  },
  {
    id: 'environment',
    topic: 'Protecting the environment',
    scene: { caption: 'Sorting waste for recycling' },
    prompts: [
      'What environmental problems affect your area most?',
      'What can ordinary people realistically do?',
      'Should responsibility sit with governments or individuals?',
    ],
  },
  {
    id: 'social_media',
    topic: 'Social media in daily life',
    scene: { caption: 'Scrolling a feed on a phone' },
    prompts: [
      'How do people use social media in your country?',
      'What are the downsides of spending time on it?',
      'How might social media change in the next ten years?',
    ],
  },
  {
    id: 'languages',
    topic: 'Learning foreign languages',
    scene: { caption: 'A language class in progress' },
    prompts: [
      'Why do people in your country learn foreign languages?',
      'What makes learning a language difficult?',
      'What is the best way to become fluent?',
    ],
  },
  {
    id: 'family_time',
    topic: 'Family life today',
    scene: { caption: 'A family sitting together' },
    prompts: [
      'How has family life changed in recent years?',
      'What pressures do families face today?',
      'What helps families stay close?',
    ],
  },
  {
    id: "public_transport",
    topic: "Public transport in your city",
    scene: { caption: "A crowded bus stop" },
    prompts: [
      "What is public transport like in your city?",
      "What problems do passengers face?",
      "How could it be improved?",
    ],
  },
  {
    id: "online_shopping",
    topic: "Shopping online",
    scene: { caption: "A parcel being delivered" },
    prompts: [
      "Why has online shopping grown so quickly?",
      "What problems can it cause?",
      "How will shopping change in the next ten years?",
    ],
  },
  {
    id: "youth_unemployment",
    topic: "Finding work as a young person",
    scene: { caption: "A queue at a job fair" },
    prompts: [
      "Why is it difficult for young people to find work?",
      "What skills do employers look for?",
      "What could help young job seekers?",
    ],
  },
  {
    id: "reading_habits",
    topic: "Reading in the modern world",
    scene: { caption: "A person reading on a bench" },
    prompts: [
      "Do people read as much as they used to?",
      "What competes with reading for people's time?",
      "How could reading be encouraged?",
    ],
  },
  {
    id: "water",
    topic: "Water and how it is used",
    scene: { caption: "A tap running into a basin" },
    prompts: [
      "How is water used in daily life in your country?",
      "What causes water to be wasted?",
      "What could be done to save water?",
    ],
  },
  {
    id: "sport_participation",
    topic: "Taking part in sport",
    scene: { caption: "A community football match" },
    prompts: [
      "Why do people take part in sport?",
      "What stops adults from staying active?",
      "How could more people be encouraged to exercise?",
    ],
  },
  {
    id: "city_safety",
    topic: "Feeling safe in a city",
    scene: { caption: "A well-lit street at night" },
    prompts: [
      "What makes people feel safe or unsafe in a city?",
      "What role does street design play?",
      "What should local authorities prioritise?",
    ],
  },
  {
    id: "old_buildings",
    topic: "Old buildings in a modern city",
    scene: { caption: "A historic building beside new towers" },
    prompts: [
      "Why do people value old buildings?",
      "What are the costs of preserving them?",
      "Should old buildings be given new uses?",
    ],
  },
  {
    id: "food_waste",
    topic: "Food waste",
    scene: { caption: "Leftover food being thrown away" },
    prompts: [
      "Why is so much food wasted?",
      "Where does most waste happen?",
      "What could households and shops do differently?",
    ],
  },
  {
    id: "remote_learning",
    topic: "Studying from home",
    scene: { caption: "A student at a laptop with notes" },
    prompts: [
      "What makes studying from home difficult?",
      "What are its advantages?",
      "What support do students need to succeed?",
    ],
  },
  {
    id: "volunteering",
    topic: "Volunteering in the community",
    scene: { caption: "Volunteers cleaning a park" },
    prompts: [
      "Why do people volunteer?",
      "What stops others from doing it?",
      "How could communities encourage volunteering?",
    ],
  },
  {
    id: "advertising",
    topic: "Advertising and its influence",
    scene: { caption: "Billboards along a street" },
    prompts: [
      "Where do people see advertising most?",
      "How does it influence what people buy?",
      "Should some advertising be restricted?",
    ],
  },
  {
    id: "elderly_care",
    topic: "Caring for older people",
    scene: { caption: "An older person with a carer" },
    prompts: [
      "How are older people cared for in your country?",
      "What challenges do families face?",
      "What could the state do to help?",
    ],
  },
  {
    id: "festivals",
    topic: "Festivals and public events",
    scene: { caption: "A crowd at an outdoor festival" },
    prompts: [
      "What festivals matter most in your country?",
      "What do such events bring to a community?",
      "What problems can large events create?",
    ],
  },
  {
    id: "digital_skills",
    topic: "Digital skills for everyday life",
    scene: { caption: "An older person being shown a phone" },
    prompts: [
      "Which digital skills are now essential?",
      "Who risks being left behind?",
      "How could these skills be taught more widely?",
    ],
  },
];

/** Part 3 — argue both sides of a statement and give an opinion. */
export const PART3_STATEMENTS: Part3Statement[] = [
  {
    id: 'social_media',
    statement:
      'Some people believe social media has had a positive impact on society, while others believe it has caused more problems than benefits. Discuss both sides of this argument and give your own opinion.',
  },
  {
    id: 'free_university',
    statement:
      'Some people argue that university education should be free for all students, while others maintain that individuals should pay for their higher education. Discuss both sides and give your opinion.',
  },
  {
    id: 'remote_work',
    statement:
      'Some people think employees should be allowed to work from home permanently, while others believe an office is necessary for good work. Discuss both views and give your own opinion.',
  },
  {
    id: 'exams',
    statement:
      'Some people believe examinations are the fairest way to measure a student, while others argue that continuous assessment gives a truer picture. Discuss both sides and give your opinion.',
  },
  {
    id: 'city_cars',
    statement:
      'Some people argue that private cars should be banned from city centres, while others say this would harm businesses and restrict freedom. Discuss both views and give your own opinion.',
  },
  {
    id: 'ai_replace',
    statement:
      'Some people welcome artificial intelligence replacing routine jobs, while others fear the damage to employment. Discuss both sides of this argument and give your own opinion.',
  },
  {
    id: 'tourism_growth',
    statement:
      'Some people believe tourism brings valuable income to a country, while others argue it damages local culture and the environment. Discuss both views and give your opinion.',
  },
  {
    id: 'young_abroad',
    statement:
      'Some people think young people should study or work abroad to broaden their horizons, while others believe they should build their careers at home. Discuss both sides and give your own opinion.',
  },
  {
    id: 'screen_children',
    statement:
      'Some people argue that children should be kept away from screens until they are older, while others say digital skills must be learned early. Discuss both views and give your opinion.',
  },
  {
    id: 'traditional_skills',
    statement:
      'Some people believe traditional crafts and skills should be actively preserved, while others argue societies should focus on modern industries. Discuss both sides and give your own opinion.',
  },
  {
    id: "remote_school",
    statement:
      "Some people believe schools should move most lessons online, while others argue that children learn best in a classroom with a teacher present. Discuss both sides and give your own opinion.",
  },
  {
    id: "public_free",
    statement:
      "Some people argue that public transport should be free for everyone, while others say passengers should pay for what they use. Discuss both views and give your opinion.",
  },
  {
    id: "retirement",
    statement:
      "Some people think the retirement age should rise as people live longer, while others believe workers deserve to stop earlier. Discuss both sides and give your own opinion.",
  },
  {
    id: "homework",
    statement:
      "Some people believe homework is essential for learning, while others argue it takes too much of a child\u2019s free time. Discuss both views and give your opinion.",
  },
  {
    id: "celebrity",
    statement:
      "Some people think famous people have a duty to behave as role models, while others say their private lives are their own. Discuss both sides and give your own opinion.",
  },
  {
    id: "plastic",
    statement:
      "Some people argue that single-use plastic should be banned entirely, while others say this would be impractical and costly. Discuss both views and give your opinion.",
  },
  {
    id: "working_hours",
    statement:
      "Some people believe a four-day working week would improve life, while others think it would damage the economy. Discuss both sides and give your own opinion.",
  },
  {
    id: "museums_free",
    statement:
      "Some people think museums and galleries should be free to enter, while others believe visitors should contribute to their upkeep. Discuss both views and give your opinion.",
  },
  {
    id: "sport_funding",
    statement:
      "Some people argue that governments should fund elite sport, while others say the money is better spent on facilities for ordinary people. Discuss both sides and give your own opinion.",
  },
  {
    id: "language_english",
    statement:
      "Some people believe everyone should learn English, while others argue that this threatens smaller languages. Discuss both views and give your opinion.",
  },
  {
    id: "advertising_children",
    statement:
      "Some people think advertising aimed at children should be banned, while others say parents should decide what their children see. Discuss both sides and give your own opinion.",
  },
  {
    id: "housing_state",
    statement:
      "Some people believe the state should provide housing for everyone who needs it, while others argue housing is best left to the market. Discuss both views and give your opinion.",
  },
  {
    id: "car_free",
    statement:
      "Some people think city centres should be closed to cars, while others believe this would harm shops and inconvenience residents. Discuss both sides and give your own opinion.",
  },
  {
    id: "gap_year",
    statement:
      "Some people believe young people should take a year off before university, while others think it delays their progress. Discuss both views and give your opinion.",
  },
  {
    id: "privacy_cameras",
    statement:
      "Some people argue that public cameras make cities safer, while others believe they intrude on privacy. Discuss both sides and give your own opinion.",
  },
];
