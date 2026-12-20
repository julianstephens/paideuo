/* oxlint-disable import/no-commonjs */
// The calendar wire contract subset is mirrored from packages/contracts/schemas/calendar.mjs.
// A regression test checks exact source parity. PocketBase hooks cannot import the web package.
const schemas={
  "PrescriptionSnapshot": {
    "type": "object",
    "properties": {
      "title": {
        "type": "string",
        "minLength": 1,
        "maxLength": 200
      },
      "sessionType": {
        "type": "string",
        "enum": [
          "climbing",
          "strength",
          "conditioning",
          "mobility",
          "other",
          "rest"
        ]
      },
      "description": {
        "type": "string",
        "maxLength": 10000
      },
      "notes": {
        "type": "string",
        "maxLength": 10000
      },
      "requiredMeasurements": {
        "type": "array",
        "items": {
          "type": "string",
          "enum": [
            "duration",
            "rpe"
          ]
        }
      },
      "plannedDurationMin": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "minimum": 0
      },
      "plannedDurationMax": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "minimum": 0
      },
      "plannedRpeMin": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      },
      "plannedRpeMax": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      },
      "plannedIntensity": {
        "anyOf": [
          {
            "type": "string",
            "enum": [
              "easy",
              "moderate",
              "hard",
              "maximal"
            ]
          },
          {
            "type": "null"
          }
        ]
      },
      "optional": {
        "type": "boolean"
      },
      "kind": {
        "type": "string"
      },
      "rest": {
        "type": "boolean"
      },
      "components": {
        "type": "array",
        "items": {
          "$ref": "#/components/schemas/PrescriptionComponent"
        }
      }
    },
    "required": [
      "title",
      "sessionType",
      "description",
      "notes",
      "plannedDurationMin",
      "plannedIntensity",
      "components"
    ]
  },
  "PrescriptionComponent": {
    "type": "object",
    "properties": {
      "key": {
        "type": "string"
      },
      "exerciseId": {
        "type": "string"
      },
      "name": {
        "type": "string"
      },
      "instructions": {
        "type": "string"
      },
      "durationMin": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "minimum": 0
      },
      "durationMax": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "minimum": 0
      },
      "classification": {
        "anyOf": [
          {
            "type": "string",
            "enum": [
              "aerobic",
              "strength",
              "movement",
              "mobility",
              "other"
            ]
          },
          {
            "type": "null"
          }
        ]
      },
      "optional": {
        "type": "boolean"
      },
      "routine": {
        "type": "object",
        "properties": {
          "id": {
            "type": "string"
          },
          "name": {
            "type": "string"
          },
          "round": {
            "type": "integer",
            "format": "int64"
          }
        },
        "required": [
          "id",
          "name",
          "round"
        ]
      },
      "samplingProtocol": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/SamplingProtocol"
          },
          {
            "type": "null"
          }
        ]
      },
      "targets": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/ComponentTargets"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "name",
      "instructions",
      "durationMin"
    ]
  },
  "SamplingProtocol": {
    "type": "object",
    "properties": {
      "kind": {
        "type": "string",
        "enum": [
          "cycling_continuous",
          "cycling_endurance",
          "cycling_benchmark",
          "cycling_4x4",
          "walking",
          "walking_intervals",
          "run_walk"
        ]
      },
      "intervalMinutes": {
        "type": "integer",
        "enum": [
          5,
          10
        ]
      },
      "requiredCueMeasurements": {
        "type": "array",
        "items": {
          "type": "string",
          "enum": [
            "watts",
            "talk"
          ]
        }
      }
    },
    "required": [
      "kind"
    ]
  },
  "ComponentTargets": {
    "type": "object",
    "properties": {
      "sets": {
        "type": "integer",
        "format": "int64"
      },
      "reps": {
        "type": "string"
      },
      "repetitions": {
        "type": "integer",
        "format": "int64"
      },
      "segments": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "type": {
              "type": "string",
              "enum": [
                "warmup",
                "work",
                "recovery",
                "cooldown"
              ]
            },
            "duration_seconds": {
              "type": "integer",
              "format": "int64"
            },
            "modality": {
              "type": "string",
              "enum": [
                "running",
                "walking"
              ]
            }
          },
          "required": [
            "type",
            "duration_seconds"
          ]
        }
      },
      "load": {
        "type": "object",
        "properties": {
          "value": {
            "type": "number"
          },
          "unit": {
            "type": "string"
          }
        },
        "required": [
          "value",
          "unit"
        ]
      },
      "intensity": {
        "type": "object",
        "properties": {
          "value": {
            "type": "number"
          },
          "min": {
            "type": "number"
          },
          "max": {
            "type": "number"
          },
          "scale": {
            "type": "string",
            "enum": [
              "RPE"
            ]
          }
        },
        "required": [
          "scale"
        ]
      },
      "grade": {
        "type": "object",
        "properties": {
          "min": {
            "type": "string"
          },
          "max": {
            "type": "string"
          }
        }
      },
      "angle_degrees": {
        "type": "number"
      },
      "work_seconds": {
        "type": "number"
      },
      "rest_seconds": {
        "type": "number"
      },
      "requiredMeasurements": {
        "type": "array",
        "items": {
          "type": "string",
          "enum": [
            "duration",
            "sets",
            "reps",
            "load",
            "rpe",
            "aerobicWatts",
            "aerobicTalk"
          ]
        }
      }
    }
  },
  "SessionCompletion": {
    "type": "object",
    "properties": {
      "completedDate": {
        "type": "string",
        "format": "date"
      },
      "actualDurationMin": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "minimum": 0
      },
      "timing": {
        "$ref": "#/components/schemas/WorkoutTiming"
      },
      "aerobicMeasurements": {
        "type": "array",
        "items": {
          "$ref": "#/components/schemas/AerobicLog"
        }
      },
      "unavailableMeasurements": {
        "type": "array",
        "items": {
          "type": "object",
          "properties": {
            "measurement": {
              "oneOf": [
                {
                  "type": "object",
                  "properties": {
                    "scope": {
                      "type": "string",
                      "enum": [
                        "session"
                      ]
                    },
                    "field": {
                      "type": "string",
                      "enum": [
                        "duration",
                        "rpe"
                      ]
                    }
                  },
                  "required": [
                    "scope",
                    "field"
                  ]
                },
                {
                  "type": "object",
                  "properties": {
                    "scope": {
                      "type": "string",
                      "enum": [
                        "component"
                      ]
                    },
                    "componentKey": {
                      "type": "string"
                    },
                    "field": {
                      "type": "string",
                      "enum": [
                        "duration",
                        "sets",
                        "reps",
                        "load",
                        "rpe",
                        "aerobicWatts",
                        "aerobicTalk"
                      ]
                    }
                  },
                  "required": [
                    "scope",
                    "componentKey",
                    "field"
                  ]
                },
                {
                  "type": "object",
                  "properties": {
                    "scope": {
                      "type": "string",
                      "enum": [
                        "cue"
                      ]
                    },
                    "componentKey": {
                      "type": "string"
                    },
                    "cueKey": {
                      "type": "string"
                    },
                    "field": {
                      "type": "string",
                      "enum": [
                        "watts",
                        "talk"
                      ]
                    }
                  },
                  "required": [
                    "scope",
                    "componentKey",
                    "cueKey",
                    "field"
                  ]
                }
              ]
            },
            "reason": {
              "type": "string"
            }
          },
          "required": [
            "measurement",
            "reason"
          ]
        }
      },
      "sessionRpe": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      },
      "notes": {
        "type": "string",
        "maxLength": 10000
      }
    },
    "required": [
      "completedDate",
      "actualDurationMin",
      "sessionRpe",
      "notes"
    ]
  },
  "WorkoutTiming": {
    "type": "object",
    "properties": {
      "startedAt": {
        "type": "integer",
        "format": "int64",
        "description": "Unix milliseconds."
      },
      "stoppedAt": {
        "type": "integer",
        "format": "int64",
        "description": "Unix milliseconds."
      },
      "sections": {
        "type": "array",
        "items": {
          "$ref": "#/components/schemas/TimedSection"
        }
      },
      "activeDurationMs": {
        "type": "integer",
        "format": "int64",
        "minimum": 0
      }
    },
    "required": [
      "startedAt",
      "stoppedAt",
      "sections"
    ]
  },
  "TimedSection": {
    "type": "object",
    "properties": {
      "target": {
        "oneOf": [
          {
            "$ref": "#/components/schemas/TimedComponent"
          },
          {
            "$ref": "#/components/schemas/TimedRoutine"
          }
        ]
      },
      "label": {
        "type": "string"
      },
      "startedAt": {
        "type": "integer",
        "format": "int64",
        "description": "Unix milliseconds."
      },
      "stoppedAt": {
        "type": "integer",
        "format": "int64",
        "description": "Unix milliseconds."
      },
      "activeDurationMs": {
        "type": "integer",
        "format": "int64",
        "minimum": 0
      }
    },
    "required": [
      "target",
      "label",
      "startedAt",
      "stoppedAt"
    ]
  },
  "TimedComponent": {
    "type": "object",
    "properties": {
      "kind": {
        "type": "string",
        "enum": [
          "component"
        ]
      },
      "key": {
        "type": "string"
      }
    },
    "required": [
      "kind",
      "key"
    ]
  },
  "TimedRoutine": {
    "type": "object",
    "properties": {
      "kind": {
        "type": "string",
        "enum": [
          "routine"
        ]
      },
      "id": {
        "type": "string"
      },
      "round": {
        "type": "integer",
        "format": "int64"
      }
    },
    "required": [
      "kind",
      "id",
      "round"
    ]
  },
  "AerobicLog": {
    "type": "object",
    "properties": {
      "componentKey": {
        "type": "string"
      },
      "protocol": {
        "$ref": "#/components/schemas/SamplingProtocol"
      },
      "samples": {
        "type": "array",
        "items": {
          "$ref": "#/components/schemas/AerobicSample"
        }
      },
      "consoleWatts": {
        "type": [
          "number",
          "null"
        ]
      },
      "consoleRpm": {
        "type": [
          "number",
          "null"
        ]
      },
      "benchmark": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/BenchmarkSetup"
          },
          {
            "type": "null"
          }
        ]
      },
      "benchmarkSeconds": {
        "type": [
          "number",
          "null"
        ]
      },
      "benchmarkRpe": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      }
    },
    "required": [
      "componentKey",
      "protocol",
      "samples"
    ]
  },
  "AerobicSample": {
    "type": "object",
    "properties": {
      "elapsedSeconds": {
        "type": "number"
      },
      "sectionStartedAt": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "description": "Unix milliseconds."
      },
      "cueSeconds": {
        "type": [
          "number",
          "null"
        ]
      },
      "bout": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64"
      },
      "phase": {
        "type": "string",
        "enum": [
          "work",
          "recovery"
        ]
      },
      "minute": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64"
      },
      "watts": {
        "type": [
          "number",
          "null"
        ]
      },
      "rpm": {
        "type": [
          "number",
          "null"
        ]
      },
      "resistance": {
        "type": [
          "number",
          "null"
        ]
      },
      "talk": {
        "anyOf": [
          {
            "type": "string",
            "enum": [
              "POS",
              "EQ",
              "NEG"
            ]
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "elapsedSeconds"
    ]
  },
  "BenchmarkSetup": {
    "type": "object",
    "properties": {
      "bike": {
        "type": "string"
      },
      "resistance": {
        "type": [
          "number",
          "null"
        ]
      },
      "targetRpm": {
        "type": [
          "number",
          "null"
        ]
      }
    },
    "required": [
      "bike",
      "resistance",
      "targetRpm"
    ]
  },
  "ComponentResult": {
    "type": "object",
    "properties": {
      "componentKey": {
        "type": "string"
      },
      "load": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/ComponentResultLoad"
          },
          {
            "type": "null"
          }
        ]
      },
      "sets": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64"
      },
      "strengthSets": {
        "type": "array",
        "items": {
          "$ref": "#/components/schemas/StrengthSetResult"
        },
        "maxItems": 1000
      },
      "reps": {
        "type": [
          "string",
          "null"
        ]
      },
      "rpe": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      },
      "durationMin": {
        "type": [
          "number",
          "null"
        ]
      },
      "rounds": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64"
      },
      "runningMin": {
        "type": [
          "number",
          "null"
        ]
      },
      "walkingMin": {
        "type": [
          "number",
          "null"
        ]
      },
      "continuousBoutMin": {
        "type": [
          "number",
          "null"
        ]
      },
      "aerobicModality": {
        "type": [
          "string",
          "null"
        ]
      },
      "notes": {
        "type": "string"
      },
      "observation": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/ComponentObservation"
          },
          {
            "type": "null"
          }
        ]
      }
    },
    "required": [
      "componentKey",
      "load",
      "sets",
      "reps",
      "rpe",
      "durationMin",
      "rounds",
      "runningMin",
      "walkingMin",
      "continuousBoutMin",
      "aerobicModality",
      "notes",
      "observation"
    ]
  },
  "ComponentResultLoad": {
    "type": "object",
    "properties": {
      "value": {
        "type": "number"
      },
      "unit": {
        "type": "string"
      }
    },
    "required": [
      "value",
      "unit"
    ]
  },
  "StrengthSetResult": {
    "type": "object",
    "properties": {
      "setNumber": {
        "type": "integer",
        "format": "int64",
        "minimum": 1,
        "maximum": 2147483648
      },
      "load": {
        "anyOf": [
          {
            "$ref": "#/components/schemas/StrengthSetLoad"
          },
          {
            "type": "null"
          }
        ]
      },
      "reps": {
        "type": [
          "string",
          "null"
        ],
        "maxLength": 200
      },
      "rpe": {
        "type": [
          "number",
          "null"
        ],
        "minimum": 1,
        "maximum": 10
      },
      "recordedAt": {
        "type": [
          "integer",
          "null"
        ],
        "format": "int64",
        "description": "Unix milliseconds.",
        "minimum": 0
      },
      "notes": {
        "type": "string",
        "maxLength": 10000
      }
    },
    "required": [
      "setNumber",
      "load",
      "reps",
      "rpe",
      "recordedAt"
    ]
  },
  "StrengthSetLoad": {
    "type": "object",
    "properties": {
      "value": {
        "type": "number",
        "minimum": 0
      },
      "unit": {
        "type": "string",
        "minLength": 1,
        "maxLength": 32
      }
    },
    "required": [
      "value",
      "unit"
    ]
  },
  "ComponentObservation": {
    "type": "object",
    "properties": {
      "category": {
        "type": "string"
      },
      "severity": {
        "type": "string",
        "enum": [
          "none",
          "mild",
          "pronounced",
          "not_assessed"
        ]
      },
      "context": {
        "type": "string"
      },
      "notes": {
        "type": "string"
      }
    },
    "required": [
      "category",
      "severity",
      "context",
      "notes"
    ]
  }
};
const object=value=>value&&typeof value==="object"&&!Array.isArray(value);
const own=(value,k)=>Object.prototype.hasOwnProperty.call(value,k);
const kind=(value,type)=>{
  switch(type){
    case "null":return value===null;
    case "object":return object(value);
    case "array":return Array.isArray(value);
    case "integer":return Number.isSafeInteger(value);
    case "number":return typeof value==="number"&&Number.isFinite(value);
    case "string":return typeof value==="string";
    case "boolean":return typeof value==="boolean";
    default:return false;
  }
};
const matches=(value,schema)=>{
  if(schema.$ref)return matches(value,schemas[schema.$ref.split("/").pop()]);
  if(schema.anyOf)return schema.anyOf.some(s=>matches(value,s));
  if(schema.oneOf)return schema.oneOf.filter(s=>matches(value,s)).length===1;
  if(![].concat(schema.type).some(type=>kind(value,type)))return false;
  if(schema.enum&&!schema.enum.includes(value))return false;
  if(value===null)return true;
  if(typeof value==="string"){
    if(schema.minLength!=null&&value.length<schema.minLength||schema.maxLength!=null&&value.length>schema.maxLength)return false;
    if(schema.format==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(value)||
      !Number.isFinite(Date.parse(value+"T00:00:00Z"))||new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value))return false;
  }
  if(typeof value==="number"&&(schema.minimum!=null&&value<schema.minimum||schema.maximum!=null&&value>schema.maximum))return false;
  if(Array.isArray(value))return (schema.maxItems==null||value.length<=schema.maxItems)&&value.every(v=>matches(v,schema.items));
  if(object(value))return (schema.required??[]).every(k=>own(value,k))&&
    Object.entries(schema.properties??{}).every(([k,s])=>!own(value,k)||matches(value[k],s));
  return true;
};
const validProjection=({prescription,completion,componentResults})=>
  matches(prescription,schemas.PrescriptionSnapshot)&&
  (completion===null||matches(completion,schemas.SessionCompletion))&&
  Array.isArray(componentResults)&&componentResults.every(result=>matches(result,schemas.ComponentResult));
module.exports={schemas,validProjection};
