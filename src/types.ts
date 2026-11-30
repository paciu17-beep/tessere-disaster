import { Timestamp } from 'firebase/firestore';

export type ConsensoValue = 'Presto il consenso' | 'Non presto';
export type ImmagineValue = 'Autorizzo' | 'Non autorizzo';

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
  importoPagato?: number;
  dataPagamento?: string;
  numeroRicevuta?: string;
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
}

export interface ImportedRowPreview {
  rowIndex: number;
  cognome: string;
  nome: string;
  cf: string;
  email: string;
  telefono: string;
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
