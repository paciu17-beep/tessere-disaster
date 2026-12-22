import { Timestamp } from 'firebase/firestore';

export type ConsensoValue = 'Presto il consenso' | 'Non presto';
export type ImmagineValue = 'Autorizzo' | 'Non autorizzo';
export type CategoriaSocio = 'Ordinario' | 'Fondatore' | 'Sostenitore' | 'Volontario';

export interface Socio {
  id: string;
  cognome: string;
  nome: string;
  cf: string;
  email: string;
  telefono: string;
  consenso24: ConsensoValue;
  consenso25: ConsensoValue;
  autorizzazioneImmagine: ImmagineValue;
  accettoStatuto: boolean;
  accettoPrivacy: boolean;
  data_registrazione: string;
  submittedByUid: string;
  quotaPagata?: boolean;
  tesseraFatta?: boolean;
  tesseraInBozza?: boolean;
  tesseraAltraAssociazione?: boolean;
  importoPagato?: number;
  dataPagamento?: string;
  numeroRicevuta?: string;
  tesseraQrImage?: string;
  tesseraQrText?: string;
  numeroProgressivo?: number;
  dataNascita?: string;
  luogoNascita?: string;
  dataAmmissione?: string;
  estremiDelibera?: string;
  categoriaSocio?: string;
  numeroTessera?: string;
  dataCessazione?: string;
  causaCessazione?: string;
  senzaCfItaliano?: boolean;
  tipoTesseraAcsi?: string;
  personaConDisabilita?: boolean;
  dataCertificatoMedico?: string;
  qualificaAcsi?: string;
  disciplineAcsi?: string[];
  disciplineConi?: string[];
  assicurazioneAcsi?: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface SocioFormState {
  cognome: string;
  nome: string;
  cf: string;
  email: string;
  telefono: string;
  consenso24: ConsensoValue | '';
  consenso25: ConsensoValue | '';
  autorizzazioneImmagine: ImmagineValue | '';
  accettoStatuto: boolean;
  accettoPrivacy: boolean;
  data_registrazione: string;
  tesseraFatta: boolean;
  tesseraInBozza: boolean;
  tesseraAltraAssociazione: boolean;
  numeroProgressivo: string;
  dataAmmissione: string;
  estremiDelibera: string;
  categoriaSocio: string;
  numeroTessera: string;
  dataCessazione: string;
  causaCessazione: string;
  senzaCfItaliano: boolean;
  tipoTesseraAcsi: string;
  personaConDisabilita: boolean;
  dataCertificatoMedico: string;
  qualificaAcsi: string;
  disciplineAcsi: string[];
  disciplineConi: string[];
  assicurazioneAcsi: string;
}

export interface ImportedRowPreview {
  rowIndex: number;
  cognome: string;
  nome: string;
  cf: string;
  email: string;
  telefono: string;
  dataRegistrazione?: string;
  numeroProgressivo?: number;
  dataAmmissione?: string;
  estremiDelibera?: string;
  categoriaSocio?: string;
  numeroTessera?: string;
  tesseraFatta?: boolean;
  tesseraInBozza?: boolean;
  quotaPagata?: boolean;
  dataCessazione?: string;
  causaCessazione?: string;
  sourceFormat?: 'standard' | 'acsi';
  consenso24: ConsensoValue;
  consenso25: ConsensoValue;
  autorizzazioneImmagine: ImmagineValue;
  valid: boolean;
  errors: string[];
}

export interface AssociationSettings {
  annoTesseramento: number;
  costoTessera: number;
}
