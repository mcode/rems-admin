# Description

The [REMS](https://www.fda.gov/drugs/drug-safety-and-availability/risk-evaluation-and-mitigation-strategies-rems) Admin application is an app that acts as a REMS Administrator in the REMS workflow. It receives [CDS Hooks](https://cds-hooks.org/) calls of the type order-sign, order-select, patient-view and encounter-start and returns CARDS containing links to relevant information and SMART Links to launch SMART on FHIR Apps. These links launch applications for completing forms needed to register the Patient, Provider, and Pharmacy in the REMS program as well as other necessary forms. The application also contains a built-in FHIR Server. This FHIR Server contains the Questionnaires, Libraries, CQL, and all other FHIR Resources needed to launch the [REMS SMART on FHIR App](https://github.com/mcode/rems-smart-on-fhir) Questionnaires. There is also a FHIR operation used for querying the REMS ETASU status.

# Getting Started with REMS Administrator

To get started, first clone the repository using a method that is most convenient for you. If using git, run the following command:

`git clone https://github.com/mcode/rems-admin.git`

The following technologies must be installed on your computer to continue:

- [NPM](https://www.npmjs.com/)
- [Node](https://nodejs.org/en)

## Initialization

After cloning the repository, the submodules must be initialized. Run the following command:

### `git submodule update --init`

Next, install the required dependencies by running the following:

### `npm install`

## Running the Mongo DB instance

The REMS Administrator relies on MongoDB for it's backing database.
Follow the mongodb setup instructions in the [REMS End to End Setup Guide](https://github.com/mcode/rems-setup/blob/main/EndToEndSetupGuide.md#mongodb).

If you would rather run with docker, follow the setup found in the [REMS Simple Setup Guide](https://github.com/mcode/rems-setup/blob/main/SimpleSetupGuide.md) (this will also setup the other REMS applications in docker as well).

## Starting the frontend

Cd into the frontend repository

### `cd frontend/`

Next, install the required dependencies by running the following:

### `npm install`

Next, start the frontend with the following:

### `npm start`

Go to the UI running on http://localhost:9090/ (or whichever port it was run on)

Still need to update docker to start the UI automatically. 

## Available Scripts

In the project directory, you can run:

### `npm start`

Runs the app in the development mode.\
Open [http://localhost:8090/cds-services](http://localhost:8090/cds-services) to view the CDS Services discovery information in the browser.

You will also see any lint errors in the console.

### `npm test`

Launches the test runner in the interactive watch mode.\
See the section about [running tests](https://create-react-app.dev/docs/running-tests/) for more information.

## Usage

The REMS Admin interacts with the [Request Generator](https://github.com/mcode/request-generator), [REMS SMART on FHIR app](https://github.com/mcode/rems-smart-on-fhir), and an [EHR](https://github.com/mcode/test-ehr). These apps are provided as part of the REMS ecosystem, but any individual part may be swapped out for something custom. The REMS Admin responds to CDS Hooks requests as well as FHIR operations for the questionnaire package ($questionnaire-package), REMS ETASU check ($rems-etasu), and dispensing authorization ($rems-rda).

Typically, a CDS Hook will be sent from the EHR to the REMS Admin, which will respond with cards that contain information about next steps. These cards may contain a link to a SMART app. Clicking on these links in the Request Generator or REMS SMART on FHIR App acting as the EHR will launch the SMART app automatically. These links will contain information on the requirements that must be met for the REMS program. This includes forms for registration and acknowledgement of the risks involved.

The FHIR server built into the REMS Admin can be queried for the questionnaire package at the Questionnaire/$questionnaire-package endpoint. This will return a FHIR Bundle with the FHIR Questionnaire and all other FHIR Resources including CQL Libraries embedded within FHIR Libraries. The FHIR Server also contains a REMS ETASU check at the GuidanceResponse/$rems-etasu endpoint. This will return a FHIR Parameter containing a GuidanceResponse with the status of the ETASU and nested GuidanceResponse for each requirement.

### REMS dispensing authorization

POST a FHIR Parameters resource to `/4_0_0/GuidanceResponse/$rems-rda` with a case number and the requesting pharmacy.

```bash
curl -fsS 'http://localhost:8090/4_0_0/GuidanceResponse/$rems-rda' \
  -H 'Content-Type: application/fhir+json' \
  --data '{
    "resourceType": "Parameters",
    "parameter": [
      {"name": "caseNumber", "valueString": "<case number>"},
      {"name": "pharmacy", "resource": {"resourceType": "HealthcareService", "id": "pharm0111"}}
    ]
  }'
```

Alternatively send a Patient and a Medication or MedicationRequest. The medication can carry RxNorm or NDC codings. The operation uses the configured product and prefers a recognized NDC when both are present. A pharmacy can be a HealthcareService or Organization. When using a different pharmacy reference than the one recorded at enrollment, include the enrolled NPI in a pharmacy identifier with system `http://hl7.org/fhir/sid/us-npi`.

If approved, the response contains a GuidanceResponse with an `rda` identifier and an `authorizationPeriod` output parameter. Search by issuing system and value using `GET /4_0_0/GuidanceResponse?identifier={system}|{value}`. The default authorization period is seven UTC calendar days.


## Routes

- `/cds-services` - The base CDS Hooks Discovery endpoint that serves a list of supported hooks/services in JSON.
- `/cds-services/rems-order-sign` - The CDS Hooks endpoint for order-sign
- `/cds-services/rems-order-select` - The CDS Hooks endpoint for order-select
- `/cds-services/rems-patient-view` - The CDS Hooks endpoint for patient-view
- `/cds-services/rems-encounter-start` - The CDS Hooks endpoint for encounter-start
- `/4_0_0 - The base of the FHIR Server
- `/4_0_0/GuidanceResponse/$rems-etasu` - The endpoint for FHIR Operation used for checking the ETASU status
  - Input requires a parameter containing the following:
    - `patient` - Patient FHIR Resource, must include `medication` with `patient`
    - `medication` - Medication or MedicationRequest FHIR Resource, must include `patient` with `medication`
    - `caseNumber` - String containing the REMS Case Number, may be sent without `patient` or `medication`
  - Returns a GuidanceResponse within a Parameter with the status
    - Contains Nested GuidanceResponse resources for each ETASU requirement with their status
- `POST /4_0_0/GuidanceResponse/$rems-rda` - Requests a REMS dispensing authorization (RDA). Include the pharmacy and one of the following.
  - The REMS case number
  - The medication with an RxNorm or NDC coding and the patient's first and last name and date of birth
- `GET /4_0_0/GuidanceResponse` - Looks up an issued RDA. Pass its number as the `identifier` query parameter, optionally qualified as `system|value`.
- `/4_0_0/Questionnaire/\<form-name\>/$questionnaire-package` - The endpoint for the FHIR Operation used for retrieving the Questionnaire package for a given form
  - Example: /4_0_0/Questionnaire/TIRFRemsPatientEnrollment/$questionnaire-package
  - This includes the Questionnaire and any other necessary FHIR resources needed for loading the questionnaire form with the REMS SMART on FHIR app

## Environment Variables

### How To Override Defaults

The .env file contains the default URI paths, which can be overwritten from the start command as follows:
a) `REACT_APP_LAUNCH_URL=http://example.com PORT=6000 npm start` or b) by specifying the environment variables and desired values in a `.env.local`.

> **Bug**: Do note that the `SMART_ENDPOINT` environment variable cannot be overwritten in a `.env.local`, it must be done in the `.env`.

Following are a list of modifiable paths:

| URI Name        | Default                                    | Description                                                                                                                 |
| --------------- | ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| AUTH_SERVER_URI | `http://localhost:8090`                    | The base url of the auth server, currently set to the base url of this app.                                                 |
| HTTPS_CERT_PATH | `server.cert`                              | Path to a certificate for encryption, allowing HTTPS. Unnecessary if using HTTP.                                            |
| HTTPS_KEY_PATH  | `server.key`                               | Path to a key for encryption, allowing HTTPS. Unnecessary if using HTTP.                                                    |
| LOGGING_LEVEL   | `debug`                                    | Amount to output in the log, can be changed to verbose, info, warn, or error.                                               |
| MONGO_DB_NAME   | `remsadmin`                                | Name of the database table being used. Should be changed if not using the Mongo instructions above.                         |
| MONGO_URL       | `mongodb://rems-user:pass@127.0.0.1:27017` | URL for the connection to the database, should be changed if not using the Mongo instructions above.                        |
| PORT            | `8090`                                     | Port that this server should run on, change if there are conflicts with port usage.                                         |
| RDA_VALIDITY_DAYS | `7`                                      | Validity of a REMS dispensing authorization in UTC calendar days.                                                          |
| MOCK_PHARMACY_ENROLLMENT | `false` | Pre-enrolls the test pharmacy for Fabhalta and Spravato on startup and reset. |
| RDA_IDENTIFIER_SYSTEM | `{RESOURCE_SERVER}/rda` | Identifier system for issued REMS dispensing authorizations. |
| RESOURCE_SERVER | `http://localhost:8090`                    | Base URL of this server, should match with port.                                                                            |
| SMART_ENDPOINT  | `http://localhost:4040/launch`             | Launch URL of associated SMART app, should be changed if not using the REMS Smart App.                                      |
| USE_HTTPS       | `false`                                    | Change to true to enable HTTPS. Ensure that HTTPS_CERT_PATH and HTTPS_KEY_PATH are valid.                                   |
| VSAC_API_KEY    | `changeMe`                                 | Replace with VSAC API key for pulling down ValueSets. Request an API Key from the [VSAC website](https://vsac.nlm.nih.gov/) |
| WHITELIST       | `http://localhost, http://localhost:3005`  | List of valid URLs for CORS. Should include any URLs the server accesses for resources.                                     |
| SERVER_NAME     | `CodeX REMS Administrator Prototype`       | Name of the server that is returned in the card source.                                                                     |
| FULL_RESOURCE_IN_APP_CONTEXT     | 'false'       | If true, the entire order resource will be included in the appContext, otherwise only a reference will be.                                                                     |
| DOCKERED_EHR_CONTAINER_NAME     | ''       | String of the EHR container name for local docker networking communication                              |

| FRONTEND_PORT            | `9080`                                             | Port that the frontend  server should run on, change if there are conflicts with port usage.                   |
| VITE_REALM | `ClientFhirServer` | Keycloak realm for frontend authentication. |
| VITE_AUTH | `http://localhost:8180` | Keycloak authentication server URL for frontend. |
| VITE_CLIENT | `app-login` | Client ID for frontend authentication. |
| VITE_SCOPE_ID | `rems-admin` | Scope identifier for the frontend application. |

# Data Rights

<div style="text-align:center">
<b>NOTICE</b>
</div>

This (software/technical data) was produced for the U. S. Government under Contract Number 75FCMC18D0047/75FCMC23D0004, and is subject to Federal Acquisition Regulation Clause 52.227-14, Rights in Data-General.


No other use other than that granted to the U. S. Government, or to those acting on behalf of the U. S. Government under that Clause is authorized without the express written permission of The MITRE Corporation.


For further information, please contact The MITRE Corporation, Contracts Management Office, 7515 Colshire Drive, McLean, VA 22102-7539, (703) 983-6000.

<div style="text-align:center">
<b>&copy;2025 The MITRE Corporation.</b>
</div>

<br />

Licensed under the Apache License, Version 2.0 (the "License"); use of this repository is permitted in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
