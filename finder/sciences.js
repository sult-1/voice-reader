// The sciences the finder can be asked for. `en` is what Gemini reads, `oa` the OpenAlex field or
// subfield, `otl` the word looked up in the Open Textbook Library.
export const SCIENCES = [
  ["chem", "الكيمياء", "chemistry (organic, inorganic, physical, analytical, quantum chemistry)", "primary_topic.field.id:16", "chemistry"],
  ["biochem", "الكيمياء الحيوية والمناعة", "biochemistry, immunology, microbiology, virology", "primary_topic.field.id:24", "microbiology"],
  ["genetics", "الوراثة والأحياء الجزيئية", "genetics, molecular and cell biology, genomics, systems biology", "primary_topic.field.id:13", "biology"],
  ["evo", "التطور والبيئة", "evolutionary biology, ecology, quantitative biology of ecosystems", "primary_topic.subfield.id:1105", "ecology"],
  ["med", "الطب", "medicine: physiology, pathology, pharmacology, radiology, clinical science", "primary_topic.field.id:27", "physiology"],
  ["epi", "الوبائيات والصحة العامة", "epidemiology, infectious disease modelling, public health methods", "primary_topic.subfield.id:2713", "epidemiology"],
  ["neuro", "علم الأعصاب", "neuroscience and computational neuroscience (not psychology)", "primary_topic.field.id:28", "neuroscience"],
  ["geo", "الجيولوجيا وباطن الأرض", "geology, geophysics, seismology, geochemistry, hydrology", "primary_topic.subfield.id:1908", "geology"],
  ["climate", "المناخ والغلاف الجوي والمحيطات", "atmospheric science, climate physics, oceanography", "primary_topic.subfield.id:1902", "climate"],
  ["math", "الرياضيات", "mathematics: analysis, algebra, probability, differential equations, optimisation", "primary_topic.field.id:26", "calculus analysis"],
  ["stats", "الإحصاء والاستدلال السببي", "statistics, Bayesian inference, causal inference, statistical learning", "primary_topic.subfield.id:2613", "statistics"],
  ["cs", "علوم الحاسب", "computer science: algorithms, systems, databases, networks, security, programming languages", "primary_topic.field.id:17", "computer science"],
  ["ai", "الذكاء الاصطناعي والروبوتات", "machine learning theory, reinforcement learning, computer vision, robotics", "primary_topic.subfield.id:1702", "machine learning"],
  ["ee", "الهندسة الكهربائية والتحكم", "electrical engineering: circuits, signals, control, communications, photonics, power electronics", "primary_topic.subfield.id:2208", "electrical engineering"],
  ["mech", "الهندسة الميكانيكية والمدنية", "mechanical, civil and aerospace engineering: solid mechanics, fluids, structures, heat transfer", "primary_topic.subfield.id:2210", "mechanics"],
  ["mat", "علم المواد", "materials science, metallurgy, polymers, semiconductors, crystallography", "primary_topic.field.id:25", "materials"],
  ["energy", "الطاقة", "energy science and engineering: solar, wind, nuclear, storage, power systems", "primary_topic.field.id:21", "energy"],
  ["agri", "الزراعة والغذاء", "agricultural science, soil science, plant science, food science and technology", "primary_topic.field.id:11", "soil"],
  ["econ", "الاقتصاد", "economics: micro and macro theory, econometrics, game theory, development, finance theory", "primary_topic.field.id:20", "economics"],
  ["arch", "الآثار وأصل الإنسان", "archaeological science, paleoanthropology, human evolution, ancient DNA", "primary_topic.subfield.id:3302", "anthropology"],
  ["phys", "الفيزياء", "physics outside relativity and cosmology: statistical, condensed matter, fluids, optics, plasma, quantum information", "primary_topic.field.id:31", "physics"],
  ["astro", "الفلك والفضاء", "astronomy, astrophysics, planetary science, space engineering", "primary_topic.subfield.id:3103", "astronomy"],
].map(([id, ar, en, oa, otl]) => ({ id, ar, en, oa, otl }));
export const START_OFF = ["phys", "astro", "ai"];   // he is already far along in these
