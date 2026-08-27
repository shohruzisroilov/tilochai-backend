import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { __validators } from '../src/services/examGenerator.js';

const { validateIelts, validateCefr } = __validators;

/**
 * These test the guard, not the model.
 *
 * The point of generating papers here rather than asking a general assistant is that
 * the format is enforced instead of requested. Each case below is a way a chat model
 * actually drifts — an extra question, a missing bullet, Part 3 sliding back into
 * Part 1, commentary bolted on. Every one of them must be refused, because a refused
 * paper falls back to the bank and never reaches a candidate.
 */

const goodIelts = () => ({
  title: 'Daily life and routines',
  part1: [
    { topic: 'Home', questions: ['Do you live in a house or a flat?', 'How long have you lived there?', 'What do you like about it?'] },
    { topic: 'Food', questions: ['What do you usually eat for breakfast?', 'Do you cook at home?', 'Has your diet changed recently?'] },
    { topic: 'Travel', questions: ['How do you get to work?', 'Do you enjoy long journeys?', 'Where did you go last year?'] },
  ],
  part2: {
    cue: 'Describe a place you like to spend time in.',
    bullets: ['where this place is', 'how often you go there', 'what you do there', 'and explain why you like it.'],
    rounding: ['Do you go there alone or with others?'],
  },
  part3: [
    { theme: 'Public spaces', questions: ['Why are public spaces important in a city?', 'Who should pay to maintain them?', 'How have they changed in recent years?'] },
    { theme: 'City life', questions: ['What makes a city pleasant to live in?', 'Will cities become more crowded in future?'] },
  ],
});

const goodCefr = () => ({
  title: 'Work and study',
  part1_1: ['Where do you live?', 'Do you work or study?', 'What do you do at weekends?'],
  part1_2: {
    topic: 'Working in an office and working from home',
    leftCaption: 'An open-plan office',
    rightCaption: 'Working at home',
    followUps: ['Which would you prefer?', 'Why do you prefer it?'],
  },
  part2: {
    topic: 'Working from home',
    sceneCaption: 'A home office',
    prompts: ['What are the advantages?', 'What problems can arise?', 'Will it become more common?'],
  },
  part3: {
    statement:
      'Some people believe employees should be allowed to work from home permanently, while others think an office is necessary for good work. Discuss both sides of this argument and give your own opinion.',
  },
});

describe('Exam paper format guard', () => {
  describe('IELTS', () => {
    test('accepts a paper that matches the format', () => {
      const paper = validateIelts(goodIelts());
      assert.ok(paper, 'a correct paper must pass');
      assert.equal(paper!.part1.length, 3);
      assert.equal(paper!.part3.reduce((n, t) => n + t.questions.length, 0), 5);
    });

    test('refuses four Part 1 topics', () => {
      const raw = goodIelts();
      raw.part1.push({ topic: 'Sport', questions: ['Do you play sport?', 'How often?', 'Why?'] });
      assert.equal(validateIelts(raw), null);
    });

    test('refuses four questions in a topic', () => {
      const raw = goodIelts();
      raw.part1[0].questions.push('And what about the neighbours?');
      assert.equal(validateIelts(raw), null);
    });

    test('refuses repeated Part 1 topics', () => {
      const raw = goodIelts();
      raw.part1[1].topic = 'Home';
      assert.equal(validateIelts(raw), null);
    });

    test('refuses a cue card that does not begin with Describe', () => {
      const raw = goodIelts();
      raw.part2.cue = 'Talk about a place you like.';
      assert.equal(validateIelts(raw), null);
    });

    test('refuses a card missing the "and explain" bullet', () => {
      const raw = goodIelts();
      raw.part2.bullets[3] = 'why you like it';
      assert.equal(validateIelts(raw), null);
    });

    test('refuses three bullets instead of four', () => {
      const raw = goodIelts();
      raw.part2.bullets = raw.part2.bullets.slice(0, 3);
      assert.equal(validateIelts(raw), null);
    });

    test('refuses the wrong number of Part 3 questions', () => {
      const raw = goodIelts();
      raw.part3[0].questions.push('And what do you think personally?');
      assert.equal(validateIelts(raw), null);
    });

    test('strips numbering the model added despite being told not to', () => {
      const raw = goodIelts();
      raw.part1[0].questions[0] = '1. Do you live in a house or a flat?';
      raw.part2.bullets[0] = '- where this place is';
      const paper = validateIelts(raw);
      assert.ok(paper);
      assert.equal(paper!.part1[0].questions[0], 'Do you live in a house or a flat?');
      assert.equal(paper!.part2.bullets[0], 'where this place is');
    });

    test('refuses junk, empty objects and nulls', () => {
      assert.equal(validateIelts(null), null);
      assert.equal(validateIelts({}), null);
      assert.equal(validateIelts('a paper'), null);
      assert.equal(validateIelts({ part1: 'Home' }), null);
    });
  });

  describe('Multilevel', () => {
    test('accepts a paper that matches the format', () => {
      const paper = validateCefr(goodCefr());
      assert.ok(paper);
      assert.equal(paper!.part1_1.questions.length, 3);
      assert.equal(paper!.part2.prompts.length, 3);
    });

    test('refuses a caption that describes rather than names', () => {
      const raw = goodCefr();
      // A caption this long is the answer to the compare question.
      raw.part1_2.leftCaption = 'A large open-plan office with many people working at desks';
      assert.equal(validateCefr(raw), null);
    });

    test('refuses the wrong number of Part 1.1 questions', () => {
      const raw = goodCefr();
      raw.part1_1.push('What is your favourite colour?');
      assert.equal(validateCefr(raw), null);
    });

    test('refuses the wrong number of Part 2 prompts', () => {
      const raw = goodCefr();
      raw.part2.prompts = raw.part2.prompts.slice(0, 2);
      assert.equal(validateCefr(raw), null);
    });

    test('refuses a Part 3 statement that never asks for an opinion', () => {
      const raw = goodCefr();
      raw.part3.statement =
        'Working from home has become far more common in recent years, and many companies now offer it as standard to their employees across a range of industries.';
      assert.equal(validateCefr(raw), null);
    });

    test('refuses a one-line Part 3 statement', () => {
      const raw = goodCefr();
      raw.part3.statement = 'What is your opinion?';
      assert.equal(validateCefr(raw), null);
    });

    test('always asks about situations, since no image is generated', () => {
      const paper = validateCefr(goodCefr());
      assert.match(paper!.part1_2.questions[0], /situations/i);
      assert.doesNotMatch(paper!.part1_2.questions[0], /pictures/i);
    });

    test('refuses junk, empty objects and nulls', () => {
      assert.equal(validateCefr(null), null);
      assert.equal(validateCefr({}), null);
      assert.equal(validateCefr({ part1_1: ['Hi'] }), null);
    });
  });
});
