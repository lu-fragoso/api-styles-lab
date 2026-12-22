export type Sex = 'female' | 'male' | 'other'

export interface Patient {
  id: string
  name: string
  birthDate: string
  sex: Sex
  insurance: string
}

export interface Practitioner {
  crm: string
  name: string
  specialty: string
}
