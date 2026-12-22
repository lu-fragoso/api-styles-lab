import type { Patient, Practitioner } from '@shared/domain'
import { generatePatients, generatePractitioners } from '@shared/seed/seed'

export class PatientRepository {
  private readonly patients: Patient[] = generatePatients()

  list(): Patient[] {
    return this.patients.map((p) => ({ ...p }))
  }

  get(id: string): Patient | undefined {
    const found = this.patients.find((p) => p.id === id)
    return found === undefined ? undefined : { ...found }
  }
}

export class PractitionerRepository {
  private readonly practitioners: Practitioner[] = generatePractitioners()

  list(): Practitioner[] {
    return this.practitioners.map((p) => ({ ...p }))
  }

  get(crm: string): Practitioner | undefined {
    const found = this.practitioners.find((p) => p.crm === crm)
    return found === undefined ? undefined : { ...found }
  }
}
