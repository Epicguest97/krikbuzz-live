import type { Config } from './config.ts';
import type { Db } from './db.ts';
import type { MatchConfig, Team } from '../shared/types.ts';

// Every team and player here is invented.
const MONSOONS: Team = {
  name: 'Mumbai Monsoons',
  short: 'MUM',
  players: ['Arjun Vaidya', 'Kabir Sahni', 'Rohan Deshpande', 'Ishaan Kulkarni', 'Dev Malhotra', 'Nikhil Barve', 'Farhan Qureshi', 'Yash Tendolkar', 'Omkar Gaikwad', 'Zaid Merchant', 'Pranav Shetty'],
};
const COMETS: Team = {
  name: 'Delhi Comets',
  short: 'DEL',
  players: ['Vihaan Khurana', 'Aarav Bhasin', 'Karan Dhillon', 'Samar Chauhan', 'Tushar Negi', 'Reyansh Tomar', 'Harsh Vardhan', 'Jatin Rawat', 'Imran Siddiqui', 'Lakshay Gulia', 'Gurnoor Bedi'],
};
const BANYANS: Team = {
  name: 'Bengaluru Banyans',
  short: 'BLR',
  players: ['Advait Hegde', 'Manish Gowda', 'Siddharth Rao', 'Tejas Kamath', 'Vikram Poonacha', 'Rahul Bhat', 'Naveen Reddy', 'Chetan Murthy', 'Akash Nayak', 'Suhas Pai', 'Darshan Urs'],
};
const TIDES: Team = {
  name: 'Chennai Tides',
  short: 'CHE',
  players: ['Karthik Raman', 'Surya Narayanan', 'Ashwath Iyer', 'Dinesh Pillai', 'Gautam Selvam', 'Hari Venkat', 'Mukund Rajan', 'Bala Murugan', 'Prithvi Anand', 'Senthil Kumaran', 'Vetri Maran'],
};

export async function seedMatches(db: Db, c: Config) {
  const insert = (id: string, title: string, venue: string, config: MatchConfig, loop: boolean) =>
    db.query(
      `INSERT INTO matches (id, title, venue, config, loop, status, interval_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO UPDATE SET interval_ms = excluded.interval_ms`,
      [id, title, venue, JSON.stringify(config), loop, loop ? 'live' : 'upcoming', c.BALL_INTERVAL_MS],
    );
  await insert('demo', 'Mumbai Monsoons v Delhi Comets', 'Marine Lines Oval, Mumbai', { teams: [MONSOONS, COMETS], oversPerInnings: c.DEMO_OVERS }, true);
  await insert('southern-derby', 'Bengaluru Banyans v Chennai Tides', 'Cubbon Park Ground, Bengaluru', { teams: [BANYANS, TIDES], oversPerInnings: 20 }, false);
}
