export interface TeamSquad {
  name: string;
  shortName: string;
  batters: string[];
  bowlers: string[];
}

export const MATCH_SQUADS: Record<string, { teamA: TeamSquad; teamB: TeamSquad }> = {
  demo: {
    teamA: {
      name: "India",
      shortName: "IND",
      batters: [
        "Rohit Sharma",
        "Yashasvi Jaiswal",
        "Virat Kohli",
        "Suryakumar Yadav",
        "Rishabh Pant",
        "Hardik Pandya",
        "Ravindra Jadeja",
        "Axar Patel",
        "Jasprit Bumrah",
        "Arshdeep Singh",
        "Kuldeep Yadav",
      ],
      bowlers: [
        "Jasprit Bumrah",
        "Arshdeep Singh",
        "Hardik Pandya",
        "Kuldeep Yadav",
        "Axar Patel",
        "Ravindra Jadeja",
      ],
    },
    teamB: {
      name: "Australia",
      shortName: "AUS",
      batters: [
        "Travis Head",
        "David Warner",
        "Mitchell Marsh",
        "Glenn Maxwell",
        "Marcus Stoinis",
        "Tim David",
        "Matthew Wade",
        "Pat Cummins",
        "Mitchell Starc",
        "Adam Zampa",
        "Josh Hazlewood",
      ],
      bowlers: [
        "Mitchell Starc",
        "Josh Hazlewood",
        "Pat Cummins",
        "Adam Zampa",
        "Glenn Maxwell",
        "Marcus Stoinis",
      ],
    },
  },
  "eng-sa-clash": {
    teamA: {
      name: "England",
      shortName: "ENG",
      batters: [
        "Phil Salt",
        "Jos Buttler",
        "Will Jacks",
        "Jonny Bairstow",
        "Harry Brook",
        "Liam Livingstone",
        "Moeen Ali",
        "Sam Curran",
        "Jofra Archer",
        "Adil Rashid",
        "Mark Wood",
      ],
      bowlers: ["Jofra Archer", "Mark Wood", "Sam Curran", "Adil Rashid", "Moeen Ali"],
    },
    teamB: {
      name: "South Africa",
      shortName: "SA",
      batters: [
        "Quinton de Kock",
        "Reeza Hendricks",
        "Aiden Markram",
        "Heinrich Klaasen",
        "David Miller",
        "Tristan Stubbs",
        "Marco Jansen",
        "Keshav Maharaj",
        "Kagiso Rabada",
        "Anrich Nortje",
        "Tabraiz Shamsi",
      ],
      bowlers: [
        "Kagiso Rabada",
        "Anrich Nortje",
        "Marco Jansen",
        "Keshav Maharaj",
        "Tabraiz Shamsi",
      ],
    },
  },
};

export function getSquadForTeam(
  matchId: string,
  teamName: string
): TeamSquad {
  const pair = MATCH_SQUADS[matchId] ?? MATCH_SQUADS.demo;
  if (pair.teamA.name === teamName) return pair.teamA;
  if (pair.teamB.name === teamName) return pair.teamB;
  return pair.teamA;
}
