// ⚠️ 全部為模擬資料（MOCK），由開發者為了測試介面而撰寫，不是真實文獻。
// - 標題前綴 [MOCK]、PMID 以 MOCK- 開頭、沒有 DOI，期刊名稱標示 synthetic。
// - 內文中的數字是虛構的，不可引用於任何研究。

import type { Section } from '../domain/types';

export interface MockPaperSeed {
  key: string;
  title: string;
  authors: string[];
  year: number;
  studyType: 'review' | 'experimental' | 'modeling';
  fullText: boolean;
  chunks: { section: Section; text: string }[];
}

const J = 'MOCK Journal of Synthetic Examples (not a real journal)';
export const MOCK_JOURNAL = J;

export const MOCK_CORPUS: MockPaperSeed[] = [
  {
    key: '0001',
    title: '[MOCK] A review of monitoring strategies for anaerobic digestion stability',
    authors: ['Mock Author A', 'Mock Author B'],
    year: 2021,
    studyType: 'review',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'This synthetic review summarizes three main routes for monitoring anaerobic digestion: offline titration of volatile fatty acids, online spectroscopy, and data-driven soft sensors. Soft sensors based on machine learning are the fastest growing branch.' },
      { section: 'introduction', text: 'Volatile fatty acids (VFA) accumulation is widely used as an early warning indicator of process instability. Direct VFA measurement by gas chromatography is accurate but slow and expensive.' },
      { section: 'discussion', text: 'We argue that the maturity of soft sensors remains low because most models were trained on a single reactor. In our interpretation, the lack of shared benchmark datasets is the main barrier to adoption.' },
      { section: 'limitations', text: 'However, this review did not assess studies published in languages other than English, and grey literature from full-scale plants was not included.' },
    ],
  },
  {
    key: '0002',
    title: '[MOCK] Estimating volatile fatty acids with a neural network soft sensor in a pilot digester',
    authors: ['Mock Author C', 'Mock Author D'],
    year: 2022,
    studyType: 'experimental',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'A neural network soft sensor was trained to estimate volatile fatty acids from pH, alkalinity, biogas flow and methane content in a pilot-scale anaerobic digester.' },
      { section: 'methods', text: 'The pilot digester had a working volume of 120 L and was operated at 37 °C with a hydraulic retention time of 20 days. Samples for VFA were taken twice per week and analysed by gas chromatography.' },
      { section: 'methods', text: 'The neural network used one hidden layer with 12 neurons; inputs were standardized and the dataset was split 70/30 by time into training and test sets.' },
      { section: 'results', text: 'On the test set the soft sensor reached a root mean square error of 310 mg/L for total VFA, compared with a baseline linear regression error of 520 mg/L.' },
      { section: 'limitations', text: 'However, the model was only validated on one reactor and its performance under feedstock changes remains unknown.' },
    ],
  },
  {
    key: '0003',
    title: '[MOCK] Transfer of machine learning models for methane yield prediction across digesters',
    authors: ['Mock Author E'],
    year: 2023,
    studyType: 'modeling',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'We examined why machine learning models for methane yield prediction fail when transferred between full-scale digesters with different feedstocks.' },
      { section: 'methods', text: 'Gradient boosted trees were trained on data from site A and tested without retraining on sites B and C. Feature distributions were compared with a population stability index.' },
      { section: 'results', text: 'Prediction error increased from 6 % at site A to 21 % at site B and 34 % at site C when the model was transferred without retraining.' },
      { section: 'discussion', text: 'The authors suggest that the degradation is mainly caused by feedstock composition shift, which changes the relationship between operational inputs and methane yield.' },
      { section: 'limitations', text: 'Future work should test domain adaptation methods; the present study could not access microbial community data, which may explain part of the cross-site failure.' },
    ],
  },
  {
    key: '0004',
    title: '[MOCK] Titration-based VFA/alkalinity ratio as a low-cost stability indicator',
    authors: ['Mock Author F', 'Mock Author G'],
    year: 2020,
    studyType: 'experimental',
    fullText: false,
    chunks: [
      { section: 'abstract', text: 'A two-point titration method was used to measure the VFA/alkalinity ratio in laboratory digesters. A ratio above 0.4 preceded process failure in all monitored reactors, while values below 0.3 indicated stable operation.' },
    ],
  },
  {
    key: '0005',
    title: '[MOCK] Online near-infrared spectroscopy for monitoring volatile fatty acids',
    authors: ['Mock Author H'],
    year: 2019,
    studyType: 'experimental',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'Near-infrared spectroscopy combined with partial least squares regression was evaluated for online monitoring of volatile fatty acids in a co-digestion plant.' },
      { section: 'methods', text: 'Spectra were collected every 15 minutes through a flow cell installed in the recirculation loop. Calibration used 85 reference samples analysed by gas chromatography.' },
      { section: 'results', text: 'The calibration model achieved a coefficient of determination of 0.87 for acetic acid but only 0.52 for propionic acid.' },
      { section: 'limitations', text: 'However, probe fouling required cleaning every two weeks, which limits unattended long-term operation.' },
    ],
  },
  {
    key: '0006',
    title: '[MOCK] Hybrid mechanistic and data-driven modelling of anaerobic digestion',
    authors: ['Mock Author I', 'Mock Author J'],
    year: 2024,
    studyType: 'modeling',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'A hybrid model combining a simplified mechanistic digestion model with a data-driven correction term was proposed to improve extrapolation beyond the training range.' },
      { section: 'methods', text: 'The mechanistic part used a two-step kinetic model; the residual was learned with a Gaussian process using temperature and organic loading rate as inputs.' },
      { section: 'results', text: 'Under organic loading rates outside the training range, the hybrid model kept the VFA prediction error below 400 mg/L, whereas the purely data-driven model exceeded 900 mg/L.' },
      { section: 'discussion', text: 'We interpret this as evidence that mechanistic structure can constrain data-driven models, although the improvement may depend on how well the kinetic parameters are calibrated.' },
    ],
  },
  {
    key: '0007',
    title: '[MOCK] Microbial community indicators of digester failure',
    authors: ['Mock Author K'],
    year: 2022,
    studyType: 'experimental',
    fullText: false,
    chunks: [
      { section: 'abstract', text: 'Shifts in the relative abundance of hydrogenotrophic methanogens were observed several days before VFA accumulation in overloaded laboratory reactors, suggesting a possible early indicator of failure.' },
    ],
  },
  {
    key: '0008',
    title: '[MOCK] Data quality issues in full-scale biogas plant datasets',
    authors: ['Mock Author L', 'Mock Author M'],
    year: 2023,
    studyType: 'review',
    fullText: true,
    chunks: [
      { section: 'abstract', text: 'This synthetic survey of full-scale biogas plant datasets reports frequent sensor drift, missing values and inconsistent sampling intervals.' },
      { section: 'results', text: 'Across the surveyed datasets, a median of 18 % of hourly records contained at least one missing sensor value.' },
      { section: 'discussion', text: 'The authors argue that many reported model accuracies are optimistic because data cleaning steps are rarely described in sufficient detail to be reproduced.' },
      { section: 'limitations', text: 'However, only plants willing to share data were included, which may bias the sample toward better-maintained facilities.' },
    ],
  },
];
