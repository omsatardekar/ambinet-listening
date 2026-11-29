# 3. The 20 recordings (scenarios) and how they match the patients

Every recording belongs to **one patient, one doctor and one visit** from **02_patients.md**. The patient's name, age, reason for visit and the doctor's specialty in the conversation are the same as in the registration, so the SOAP note can be checked against what the front desk entered.

* Difficulty is **medium** on purpose. Most facts are said clearly (medicines with doses, allergies, vitals, the plan). What makes them realistic: interruptions, a relative answering for the patient, a nurse or a technician speaking, corrections, small talk, and a few sentences where the patient is unsure. They are **not** built to hide facts (the earlier 20 did).
* Different speaker mixes: doctor + patient, + nurse, + caregiver, + family member, + other clinical staff (respiratory technician, medical assistant). Voices and accents differ (US, Indian, British).
* Length: **4.5 to 7 minutes of audio each** (measured: S01 7:06, S12 6:35, most 5 to 6:15, shortest S19 4:29), shorter than the earlier 11-minute ones. All 20 passed the format check (mono, 16-bit, 16 kHz).
* Audio files: `data/recordings/<folder>/audio.wav`. Spoken text: `data/scenarios/<folder>/dialogue.txt`. Source text you can edit: `data/scenarios_src/*.txt`.
* To rebuild after an edit:
  ```
  python scripts/build_module3_scenarios.py --src data/scenarios_src --out data/scenarios --no-length-check
  python scripts/ambient_tts.py generate --scenarios data/scenarios --out data/recordings --scenario-voices --only s05
  ```

## Overview

| # | Folder (inside data/recordings) | Patient | Doctor | Visit | Speakers |
|---|---|---|---|---|---|
| S01 | encounter_m3_s01_raman_sharma_chest_tightness | Raman Sharma, 60 M | Dr. Rossi (Cardiology) | 1st, new | nurse, doctor, patient |
| S02 | encounter_m3_s02_linda_hargrove_high_sugar | Linda Hargrove, 47 F | Dr. Chen (Endocrinology) | 1st, new | doctor, patient |
| S03 | encounter_m3_s03_tyler_brooks_night_cough | Tyler Brooks, 8 M | Dr. Adeyemi (Pediatrics) | 1st, new | doctor, mother (caregiver), child |
| S04 | encounter_m3_s04_dorothy_kowalski_knee_pain | Dorothy Kowalski, 78 F | Dr. Park (Orthopedics) | 1st, new | doctor, patient, daughter (family) |
| S05 | encounter_m3_s05_marcus_johnson_back_pain | Marcus Johnson, 34 M | Dr. Whitaker (Family Medicine) | 1st, **walk-in** | medical assistant, doctor, patient |
| S06 | encounter_m3_s06_aisha_khan_cough_wheeze | Aisha Khan, 29 F | Dr. Pillai (Pulmonology) | 1st, new | doctor, patient, respiratory technician |
| S07 | encounter_m3_s07_robert_alvarez_stomach_burning | Robert Alvarez, 55 M | Dr. Nair (Internal Medicine) | 1st, doctor changed at desk | doctor, patient |
| S08 | encounter_m3_s08_harold_bennett_warfarin_review | Harold Bennett, 72 M | Dr. Rossi (Cardiology) | existing, review | doctor, patient, wife (family) |
| S09 | encounter_m3_s09_sofia_ramirez_thyroid_dose | Sofia Ramirez, 41 F | Dr. Chen (Endocrinology) | existing, review | doctor, patient |
| S10 | encounter_m3_s10_walter_pruitt_copd_after_hospital | Walter Pruitt, 66 M | Dr. Pillai (Pulmonology) | existing, after hospital | doctor, patient, respiratory therapist |
| S11 | encounter_m3_s11_chloe_anderson_anxiety_sleep | Chloe Anderson, 24 F | Dr. Whitaker (Family Medicine) | existing (consent block first) | doctor, patient |
| S12 | encounter_m3_s12_george_papadopoulos_memory | George Papadopoulos, 81 M | Dr. Nair (Internal Medicine) | existing, memory | nurse, doctor, patient, daughter |
| S13 | encounter_m3_s13_raman_sharma_stress_test_results | Raman Sharma | Dr. Rossi | **2nd visit** (after S01 is signed) | doctor, patient, wife |
| S14 | encounter_m3_s14_linda_hargrove_three_month_check | Linda Hargrove | Dr. Chen | **2nd visit** (after S02) | doctor, patient |
| S15 | encounter_m3_s15_tyler_brooks_asthma_review | Tyler Brooks | Dr. Adeyemi | **2nd visit** (after S03) | doctor, mother, child |
| S16 | encounter_m3_s16_dorothy_kowalski_knee_injection | Dorothy Kowalski | Dr. Park | **2nd visit** (after S04) | nurse, doctor, patient, daughter |
| S17 | encounter_m3_s17_harold_bennett_inr_too_high | Harold Bennett | Dr. Rossi | **2nd visit** (after S08) | nurse, doctor, patient, wife |
| S18 | encounter_m3_s18_walter_pruitt_inhaler_and_quitting | Walter Pruitt | Dr. Pillai | **2nd visit** (after S10) | doctor, patient, clinical staff (vaccine) |
| S19 | encounter_m3_s19_chloe_anderson_four_week_review | Chloe Anderson | Dr. Whitaker | **2nd visit** (after S11) | doctor, patient |
| S20 | encounter_m3_s20_george_papadopoulos_test_results | George Papadopoulos | Dr. Nair | **2nd visit** (after S12) | doctor, patient, daughter |

Order rule: a follow-up (S13 to S20) is recorded **after** the first visit of the same patient has been **signed**, so the chart shows the earlier visit.

## What each recording contains (use it to check the SOAP note)

**S01 Raman Sharma.** Nurse reads vitals first: BP 148/92, pulse 78, oxygen 98 %, weight 82 kg. Chest tightness on exertion for 3 weeks, ~5 min, relieved by rest; father had a heart attack at 58; ex-smoker (stopped 12 years ago); amlodipine 5 mg; no drug allergies. Plan: ECG, blood tests, stress test, aspirin 81 mg, atorvastatin 20 mg, nitroglycerin spray, back in 2 weeks, 911 if pain at rest or > 15 min.

**S02 Linda Hargrove.** HbA1c 8.1 %; thirsty, night urination, blurred vision for 3 months; +15 lb in 2 years; mother diabetic; lisinopril 10 mg, ibuprofen sometimes; **sulfa allergy (rash)**; weight 201 lb, BMI 33, BP 134/84. Plan: type 2 diabetes, metformin 500 mg with dinner then twice a day, diabetes educator, eye exam, kidney tests, repeat A1c in 3 months, walk 30 min.

**S03 Tyler Brooks.** The **mother gives most of the history.** Night cough 6 weeks, wheeze after soccer, eczema as a baby, cat and pollen allergy, father has asthma, cetirizine 5 mg in spring, no drug allergy. Weight 27 kg, temp 36.8, pulse 92, resp 22, oxygen 98 %, expiratory wheeze. Plan: albuterol 2 puffs with spacer before sports, fluticasone 44 mcg one puff twice a day, action plan, school form, 4 weeks.

**S04 Dorothy Kowalski.** The **daughter corrects the patient** (ibuprofen "a few times" is really every day). Right knee pain 5 months, gave way, fell on ice last month; lisinopril 20 mg, amlodipine 5 mg, vitamin D; **codeine allergy (vomiting)**; X-ray: inner joint narrowing = osteoarthritis. Plan: stop daily ibuprofen, acetaminophen up to 3 x 1000 mg, diclofenac gel, physical therapy, cane, rail on the step, injection if no better in 6 weeks.

**S05 Marcus Johnson.** Walk-in; a medical assistant gives the handover (BP 126/80, pulse 74). Back pain 4 days after lifting a pallet, right buttock/thigh radiation, no red flags, ibuprofen 400 mg twice a day, no allergies. Exam: spasm, straight-leg raise negative. Plan: naproxen 500 mg twice a day for 7 days, cyclobenzaprine 5 mg at night, heat, light-duty note for a week.

**S06 Aisha Khan.** Cough and wheeze for 5 weeks after a cold, childhood asthma, stopped vaping 2 months ago, damp bathroom, **penicillin allergy (childhood rash)**. A technician does **spirometry in the room**: FEV1 78 % of predicted, +14 % after albuterol. Plan: asthma flare, albuterol as needed, fluticasone 110 mcg 2 puffs twice a day, fix the mold, back in 4 weeks.

**S07 Robert Alvarez.** Burning upper stomach pain 2 months, **ibuprofen 600 mg 2 to 3 times a day for 4 months** (shoulder), lost 6 lb, uncle had stomach cancer, simvastatin 20 mg, no allergies, coffee 5 to 6 cups, 3 whiskeys at weekends, ex-smoker. BP 130/84, weight 188 lb. Plan: stop ibuprofen, omeprazole 40 mg for 8 weeks, blood count and H. pylori test, referral for endoscopy, back in 4 weeks.

**S08 Harold Bennett.** Atrial fibrillation on warfarin 5 mg Monday to Friday and 2.5 mg weekends, metoprolol 50 mg twice a day, atorvastatin 40 mg; **sulfa allergy**; one nosebleed 3 weeks ago; INR 2.6; BP 132/78, drops 12 mmHg on standing. Plan: no changes, INR in 4 weeks, avoid ibuprofen, talk about apixaban next time.

**S09 Sofia Ramirez.** Hypothyroid on levothyroxine 75 mcg, TSH 6.8; she takes it with **calcium 600 mg, iron and coffee**. Wants a baby within a year; no allergies. Plan: take levothyroxine alone 30 to 60 min before breakfast, calcium and iron 4 hours apart, increase to 88 mcg, TSH in 6 to 8 weeks, prenatal vitamin, call as soon as she is pregnant.

**S10 Walter Pruitt.** COPD, 6 days in hospital, discharged 10 days ago; oxygen 92 % at rest; tiotropium + albuterol 4 to 5 times a day; smokes 10 a day (40 pack-years); **morphine allergy (itching)**. The respiratory therapist teaches the new inhaler. Plan: triple inhaler (fluticasone/umeclidinium/vilanterol) daily, rescue inhaler only when needed, pulmonary rehab, varenicline, vaccines, 4 weeks.

**S11 Chloe Anderson.** Anxiety, sleeps 3 to 4 hours since a new job, two panic attacks, 4 energy drinks and 2 coffees a day, wine a few nights; no self-harm thoughts; oral contraceptive only, no allergies. The doctor asks the questionnaire out loud: score 14. Plan: sertraline 25 mg then 50 mg, cognitive behavioural therapy, less caffeine and alcohol, 4 weeks, crisis line 988.

**S12 George Papadopoulos.** Daughter reports forgetting appointments, unopened bills, repeated questions, got lost driving twice. Amlodipine 5 mg, lisinopril 10 mg, metformin 500 mg twice a day; **penicillin allergy (hives)**; poor hearing left ear. A nurse does the memory test: **22/30**. Plan: B12, thyroid, kidney labs, MRI, hearing test, memory clinic, pill organiser, no driving alone.

**S13 Raman Sharma (2nd).** Results: ECG normal, LDL 142, HDL 38, A1c 5.9, creatinine 0.9; stress test stopped at 7 minutes with ST changes. Used the spray once (headache). Home BP 130 to 138. Plan: coronary CT angiogram, atorvastatin 20 → 40 mg, add metoprolol succinate 25 mg daily, keep aspirin and amlodipine.

**S14 Linda Hargrove (2nd).** A1c 7.0 (was 8.1), 9 lb lost, metformin 1000 mg morning + 500 mg evening, eye exam normal, kidneys normal, BP 128/80, LDL 126. Plan: add rosuvastatin 10 mg, flu shot, A1c in 3 months.

**S15 Tyler Brooks (2nd).** Night cough nearly gone, played the whole match, one cold with wheeze managed with albuterol, mother removed the carpet, worry about steroid and growth (height 128 cm, weight 27.8 kg). Plan: continue both inhalers 3 months, flu vaccine today.

**S16 Dorothy Kowalski (2nd).** Pain 5/10 (was 8), 4 physical therapy sessions, took 4 ibuprofen in 2 weeks; nurse assists **a steroid injection into the right knee** (triamcinolone 40 mg with lidocaine); risks explained; codeine allergy; no blood thinners. Review in 3 months.

**S17 Harold Bennett (2nd).** **INR 4.6** after **ciprofloxacin** from urgent care; bruises, nosebleed this morning; no vitamin K. Plan: hold warfarin 2 days, restart 4 mg weekdays and 2 mg weekends, INR in 3 days, call the urgent care, call before any new medicine.

**S18 Walter Pruitt (2nd).** Rescue inhaler once a day, oxygen 94 %, varenicline for 2 weeks (nausea, vivid dreams), 3 cigarettes a day, quit date next Monday, rehab starts next week; the clinical staff give the pneumonia vaccine.

**S19 Chloe Anderson (2nd).** Sertraline 50 mg, sleeping 5 to 6 hours, anxiety score 8 (was 14), one coffee, therapy started. Plan: continue sertraline, review in 8 weeks.

**S20 George Papadopoulos (2nd).** B12 280 (low-normal), thyroid, kidney and calcium normal, A1c 6.9, MRI mild shrinkage and small vessel changes, moderate left hearing loss. Plan: B12 1000 mcg daily, hearing aid, memory clinic in January, **no driving**, power of attorney.

## Which recordings to use for what

**Suggested 5 for the real test (upload these):** S01 (nurse + doctor + patient, new), S04 (family member corrects the patient), S06 (technician spirometry), S12 (four speakers, memory test), S17 (follow-up with a medicine interaction).
**Keep for the demo:** S03 (child and mother), S10 (inhaler teaching), S13 (results and a plan), S16 (procedure with a nurse), S02 (clean, patient-friendly) and the rest as spares.

Everything here is fictional and synthetic: not real patients, not medical advice.
