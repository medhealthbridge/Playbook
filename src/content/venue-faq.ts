/**
 * The questions players ask a venue, for "Ask the venue".
 * - `auto`: answered from the venue's own data (hours, prices, courts…). The owner can add a note.
 * - `choices`: ready answers the owner taps to fill the answer box, then edits.
 * Keywords are matched on normalized text (lowercase, no accents, no punctuation), English and Tagalog/Taglish.
 * Longer phrases score higher than single words; "!word" is a strong keyword that settles the topic on its own.
 */
export type FaqAuto = "hours" | "prices" | "payment" | "courts" | "openplay" | "location" | "freedays" | "friends" | "cancel" | "rentals";

export type FaqTopic = {
  key: string;
  group: string;
  question: string;
  keywords: string[];
  auto?: FaqAuto;
  choices?: string[];
};

export const FAQ_GROUPS = ["Booking", "Prices & payment", "Courts & gear", "Open play", "Location & facilities", "Rules", "Events", "Contact"] as const;

export const FAQ_TOPICS: FaqTopic[] = [
  // Booking
  { key: "hours", group: "Booking", question: "What are your opening hours?", auto: "hours",
    keywords: ["opening hours", "what time", "anong oras", "open ba", "bukas ba", "open today", "close", "closing", "sarado", "hours", "oras", "bukas", "open"] },
  { key: "holidays", group: "Booking", question: "Are you open on holidays?",
    keywords: ["!holiday", "!pasko", "!christmas", "!new year", "!bagong taon", "!holy week", "!semana santa", "!undas", "piyesta"],
    choices: ["Yes, we're open on holidays with our usual hours.", "We're closed on major holidays (Christmas Day, New Year's Day, Good Friday).", "Holiday hours are different: please check our News for the schedule."] },
  { key: "advance", group: "Booking", question: "How far ahead can I book? Can I book for today?",
    keywords: ["how far ahead", "advance booking", "book in advance", "same day", "today", "ngayon", "mamaya", "next week", "advance", "reserve"],
    choices: ["You can book up to 14 days ahead on Playbook, including same-day if a time is still open."] },
  { key: "walkin", group: "Booking", question: "Can I just walk in without booking?",
    keywords: ["walk in", "walk-in", "walkin", "without booking", "no booking", "punta na lang", "diretso"],
    choices: ["Yes, walk-ins are welcome if a court is free. Booking ahead guarantees your time.", "Booking is required. Please reserve on Playbook before coming."] },
  { key: "cancel", group: "Booking", question: "How do I cancel or move my booking? Can I get a refund?", auto: "cancel",
    keywords: ["cancel", "cancellation", "refund", "reschedule", "move my booking", "change my booking", "ibalik", "rebook", "resched"] },
  { key: "late", group: "Booking", question: "I'm running late. Is there a grace period?",
    keywords: ["late", "running late", "grace period", "traffic", "ma-late", "malate", "delayed"],
    choices: ["There's a 10-minute grace period. After that your booking still ends at the same time.", "Your time starts at the booked time, even if you arrive late."] },
  { key: "rain", group: "Booking", question: "What happens if it rains?",
    keywords: ["rain", "raining", "umuulan", "ulan", "bagyo", "typhoon", "weather", "storm", "wet court"],
    choices: ["Our courts are covered, so we play rain or shine.", "If rain stops play, we'll move your booking to another day for free.", "Bookings go ahead in light rain. In heavy rain we'll contact you to rebook."] },
  // Prices & payment
  { key: "prices", group: "Prices & payment", question: "How much is a court per hour?", auto: "prices",
    keywords: ["how much", "magkano", "price", "prices", "rate", "rates", "per hour", "fee", "cost", "presyo", "bayad"] },
  { key: "discounts", group: "Prices & payment", question: "Do you have discounts or packages?",
    keywords: ["discount", "discounts", "promo", "package", "packages", "student", "senior", "pwd discount", "membership", "member", "loyalty", "group rate", "bulk"],
    choices: ["Students get 10% off on weekdays before 5 PM (show your ID).", "Senior citizens and PWD get the discount required by law (show your ID).", "We don't have discounts right now. Follow us to hear about promos."] },
  { key: "payment", group: "Prices & payment", question: "How can I pay?", auto: "payment",
    keywords: ["how to pay", "how can i pay", "payment", "pay", "gcash", "maya", "card", "cash", "qr", "bank transfer", "paano magbayad", "bayaran"] },
  { key: "downpayment", group: "Prices & payment", question: "Do I pay in full or just a downpayment?",
    keywords: ["downpayment", "down payment", "deposit", "full payment", "pay in full", "partial", "reservation fee"],
    choices: ["A deposit confirms your booking. Pay the rest at the venue.", "Full payment is required to confirm your booking."] },
  { key: "receipt", group: "Prices & payment", question: "Do you issue official receipts?",
    keywords: ["official receipt", "receipt", "invoice", "resibo", "bir"],
    choices: ["Yes, ask the front desk for an official receipt.", "We issue an acknowledgment receipt. Official receipts on request."] },
  { key: "freedays", group: "Prices & payment", question: "Do you have free play days?", auto: "freedays",
    keywords: ["free play", "free day", "free", "libre", "walang bayad"] },
  // Courts & gear
  { key: "courts", group: "Courts & gear", question: "What courts do you have? Indoor or outdoor?", auto: "courts",
    keywords: ["what courts", "how many courts", "indoor", "outdoor", "covered", "surface", "court", "courts", "ilang court"] },
  { key: "rentals", group: "Courts & gear", question: "Can I rent paddles, rackets or balls?", auto: "rentals",
    keywords: ["rent", "rental", "paddle", "paddles", "racket", "rackets", "raketa", "ball", "balls", "shuttlecock", "equipment", "gamit", "hiram", "borrow"] },
  { key: "lights", group: "Courts & gear", question: "Do you have lights for night games? Aircon or fans?",
    keywords: ["lights", "night", "gabi", "aircon", "air conditioned", "electric fan", "fans", "mainit", "hot", "ventilation"],
    choices: ["Yes, all courts have LED lights for night games.", "Our indoor courts are air-conditioned.", "We have industrial fans on every court."] },
  { key: "food", group: "Courts & gear", question: "Do you sell food or drinks? Can we bring our own?",
    keywords: ["food", "drinks", "water", "tubig", "pagkain", "snacks", "canteen", "bring our own", "outside food", "pwede magdala", "inumin"],
    choices: ["We sell water, sports drinks and snacks. Outside food is welcome.", "Outside food and drinks are allowed, please keep the courts clean.", "No outside food on the courts. Drinking water is allowed."] },
  // Open play
  { key: "openplay", group: "Open play", question: "When is open play, and how much?", auto: "openplay",
    keywords: ["open play", "openplay", "drop in", "drop-in", "social play", "laro", "sali", "join a game", "queue"] },
  { key: "level", group: "Open play", question: "Is open play beginner-friendly? What skill level?",
    keywords: ["!beginner", "!newbie", "!baguhan", "!skill level", "level", "intermediate", "advanced", "first time", "!di marunong"],
    choices: ["Everyone is welcome. Games are matched by level so beginners play beginners.", "Our open play is for intermediate players and up. Ask us about beginner sessions."] },
  { key: "friends", group: "Open play", question: "Can I register my friends?", auto: "friends",
    keywords: ["friends", "friend", "barkada", "kasama", "register others", "group", "isama"] },
  { key: "queue", group: "Open play", question: "How does the queue work?",
    keywords: ["how does the queue", "queue", "pila", "rotation", "next game", "who plays next", "waiting"],
    choices: ["Check in at the desk, then you join the queue. The facilitator fills courts in order, mixing winners and losers so everyone plays."] },
  // Location & facilities
  { key: "location", group: "Location & facilities", question: "Where are you and how do I get there?", auto: "location",
    keywords: ["where", "saan", "address", "location", "directions", "how to get there", "paano pumunta", "landmark", "map", "waze"] },
  { key: "parking", group: "Location & facilities", question: "Is there parking?",
    keywords: ["parking", "park", "paradahan", "car", "kotse", "motor", "motorcycle", "bike rack"],
    choices: ["Free parking for players.", "Paid parking nearby.", "Street parking only.", "No parking. Motorcycles can park at the side."] },
  { key: "amenities", group: "Location & facilities", question: "Do you have restrooms, showers or lockers?",
    keywords: ["restroom", "restrooms", "cr", "comfort room", "toilet", "banyo", "shower", "showers", "locker", "lockers", "changing room", "bihis"],
    choices: ["We have restrooms, showers and lockers.", "We have restrooms and a changing area. No showers.", "Restrooms only."] },
  { key: "wifi", group: "Location & facilities", question: "Is there Wi-Fi? Is it PWD-accessible? Can people watch?",
    keywords: ["wifi", "wi fi", "internet", "pwd", "wheelchair", "accessible", "ramp", "elevator", "spectators", "watch", "nood", "manood", "waiting area"],
    choices: ["Free Wi-Fi in the waiting area.", "The venue is on the ground floor with a ramp, wheelchair-accessible.", "Spectators are welcome in the seating area."] },
  // Rules
  { key: "dress", group: "Rules", question: "Is there a dress code? What shoes?",
    keywords: ["dress code", "attire", "shoes", "sapatos", "rubber shoes", "non marking", "non-marking", "slippers", "tsinelas", "what to wear", "suot"],
    choices: ["Non-marking court shoes only. No slippers or black-soled shoes.", "Proper sports attire and rubber shoes, please."] },
  { key: "kids", group: "Rules", question: "Are kids allowed? Pets? Smoking?",
    keywords: ["kids", "children", "bata", "anak", "age limit", "minor", "pets", "dog", "aso", "smoking", "vape", "yosi"],
    choices: ["Kids are welcome with an adult.", "No pets except service animals.", "No smoking or vaping anywhere in the venue."] },
  { key: "coach", group: "Rules", question: "Can I bring my own coach? Do you offer lessons?",
    keywords: ["coach", "coaching", "lesson", "lessons", "training", "trainer", "clinic", "turo", "magturo", "learn"],
    choices: ["You can bring your own coach at no extra charge.", "We offer lessons with our in-house coaches. Message us to schedule.", "Outside coaches pay a coaching fee. Ask the front desk."] },
  // Events
  { key: "events", group: "Events", question: "Can I rent the whole venue for an event?",
    keywords: ["event", "events", "rent the whole", "exclusive", "company outing", "team building", "birthday", "party", "private event", "buong venue"],
    choices: ["Yes! Send us the date, number of people and courts you need and we'll send a quote."] },
  { key: "tournaments", group: "Events", question: "Do you run tournaments or leagues?",
    keywords: ["tournament", "tournaments", "league", "leagues", "competition", "paligsahan", "liga"],
    choices: ["Yes, follow us to get announcements for upcoming tournaments.", "Not right now, but you can rent the venue to host your own."] },
  // Contact
  { key: "contact", group: "Contact", question: "How do I contact you directly?",
    keywords: ["contact", "phone", "number", "call", "text", "facebook", "fb", "messenger", "email", "tawag", "numero"],
    choices: ["Send a message here and we'll reply in Playbook."] },
];

export const topicByKey = (key: string) => FAQ_TOPICS.find((t) => t.key === key);
